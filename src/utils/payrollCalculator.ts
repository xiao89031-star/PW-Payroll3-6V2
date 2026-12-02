import {
  CustomSalaryItem,
  Employee,
  OvertimeRecord,
  OvertimeUnit,
  PayrollLeaveSummary,
  PayrollRecord,
} from '../types';

export type PayrollFieldAccessRole = 'profile_readonly' | 'editable' | 'calculated_readonly';

export type SalaryFieldsMap = Record<string, string | number | null>;

/**
 * Canonical column keys for Columns B to AC in the HR Payroll spreadsheet.
 */
export const PAYROLL_KEYS = {
  // A. Employee Profile Fields (Read-Only in Payroll Breakdown)
  NAME: '姓名', // B
  ID_NUMBER: '证件号', // C
  POSITION: '岗位', // D
  ABA_ACCOUNT: 'ABA账户', // F
  ABA_NAME: 'ABA名称', // G

  // B. Editable Salary & Attendance Fields
  LEAVE_RULES: '休假规则', // E
  BASIC_SALARY: '基本工资', // H
  DAILY_WAGE: '日均工资', // I
  EXPECTED_ATTENDANCE: '应出勤', // J
  ACTUAL_ATTENDANCE: '实际出勤', // K
  OVERTIME_DAYS: '加班天数', // L
  OVERTIME_PAY: '加班工资', // M
  HOLIDAY_PAY: '节假日薪资', // N
  PERFORMANCE_BONUS: '业绩奖励', // O
  OTHER_ALLOWANCES: '其他补贴', // P
  RESERVE_FUND_DEDUCTION: '备用金扣款', // R
  EQUIPMENT_DEDUCTION: '装备扣款', // S
  ATTENDANCE_DEDUCTION: '考勤扣款', // T
  BUSINESS_DEDUCTION: '业务扣款', // U
  SOCIAL_SECURITY_DEDUCTION: '社保扣款', // V
  ADVANCE_SALARY: '预支工资', // Y
  SPOUSE_INFO: '夫妻', // Z
  CHILDREN_INFO: '孩子', // AA
  SALARY_TAX: '工资税金', // AB

  // C. System-Calculated Read-Only Fields
  TOTAL_ALLOWANCES: '补贴合计', // Q
  TOTAL_DEDUCTIONS: '扣款合计', // W
  GROSS_SALARY: '税前工资 Gross Salary', // X
  NET_SALARY: '应发工资 Net Salary', // AC
} as const;

export const PROFILE_READONLY_KEYS = new Set<string>([
  PAYROLL_KEYS.NAME,
  PAYROLL_KEYS.ID_NUMBER,
  PAYROLL_KEYS.POSITION,
  PAYROLL_KEYS.ABA_ACCOUNT,
  PAYROLL_KEYS.ABA_NAME,
]);

export const CALCULATED_READONLY_KEYS = new Set<string>([
  PAYROLL_KEYS.DAILY_WAGE,
  PAYROLL_KEYS.TOTAL_ALLOWANCES,
  PAYROLL_KEYS.TOTAL_DEDUCTIONS,
  PAYROLL_KEYS.GROSS_SALARY,
  PAYROLL_KEYS.NET_SALARY,
]);

export const TEXT_EDITABLE_KEYS = new Set<string>([
  PAYROLL_KEYS.LEAVE_RULES,
  PAYROLL_KEYS.SPOUSE_INFO,
  PAYROLL_KEYS.CHILDREN_INFO,
]);

export const NUMERIC_CALCULATION_COMPONENT_KEYS = [
  PAYROLL_KEYS.BASIC_SALARY,
  PAYROLL_KEYS.DAILY_WAGE,
  PAYROLL_KEYS.EXPECTED_ATTENDANCE,
  PAYROLL_KEYS.ACTUAL_ATTENDANCE,
  PAYROLL_KEYS.OVERTIME_DAYS,
  PAYROLL_KEYS.OVERTIME_PAY,
  PAYROLL_KEYS.HOLIDAY_PAY,
  PAYROLL_KEYS.PERFORMANCE_BONUS,
  PAYROLL_KEYS.OTHER_ALLOWANCES,
  PAYROLL_KEYS.RESERVE_FUND_DEDUCTION,
  PAYROLL_KEYS.EQUIPMENT_DEDUCTION,
  PAYROLL_KEYS.ATTENDANCE_DEDUCTION,
  PAYROLL_KEYS.BUSINESS_DEDUCTION,
  PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION,
  PAYROLL_KEYS.ADVANCE_SALARY,
  PAYROLL_KEYS.SALARY_TAX,
] as const;

export const FIELD_ALIASES: Record<string, string[]> = {
  [PAYROLL_KEYS.NAME]: ['姓名', 'Name', 'Employee Name', 'Col_B'],
  [PAYROLL_KEYS.ID_NUMBER]: ['证件号', 'ID / Passport No.', 'ID Number', 'Col_C'],
  [PAYROLL_KEYS.POSITION]: ['岗位', 'Position', '职位', 'Col_D'],
  [PAYROLL_KEYS.LEAVE_RULES]: ['休假规则', 'Leave Policy', 'Leave Rules', 'Col_E'],
  [PAYROLL_KEYS.ABA_ACCOUNT]: ['ABA账户', 'ABA Account', 'Col_F'],
  [PAYROLL_KEYS.ABA_NAME]: ['ABA名称', 'ABA Name', 'ABA Account Name', 'Col_G'],
  [PAYROLL_KEYS.BASIC_SALARY]: ['基本工资', 'Basic Salary', 'Col_H'],
  [PAYROLL_KEYS.DAILY_WAGE]: ['日均工资', 'Daily Wage', 'Daily Rate', 'Col_I'],
  [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: ['应出勤', 'Expected Attendance', 'Expected Attendance Days', 'Col_J'],
  [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: ['实际出勤', 'Actual Attendance', 'Actual Attendance Days', 'Col_K'],
  [PAYROLL_KEYS.OVERTIME_DAYS]: ['加班天数', 'Overtime Days', 'Col_L'],
  [PAYROLL_KEYS.OVERTIME_PAY]: ['加班工资', 'Overtime Pay', 'Col_M'],
  [PAYROLL_KEYS.HOLIDAY_PAY]: ['节假日薪资', 'Holiday Pay', 'Col_N'],
  [PAYROLL_KEYS.PERFORMANCE_BONUS]: ['业绩奖励', 'Performance Bonus', 'Col_O'],
  [PAYROLL_KEYS.OTHER_ALLOWANCES]: ['其他补贴', 'Other Allowances', 'Other Allowance', 'Col_P'],
  [PAYROLL_KEYS.TOTAL_ALLOWANCES]: ['补贴合计', 'Total Allowances', 'Col_Q'],
  [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: ['备用金扣款', 'Reserve Fund Deduction', 'Petty Cash Deduction', 'Col_R'],
  [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: ['装备扣款', 'Equipment Deduction', 'Col_S'],
  [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: ['考勤扣款', 'Attendance Deduction', 'Col_T'],
  [PAYROLL_KEYS.BUSINESS_DEDUCTION]: ['业务扣款', 'Business Deduction', 'Col_U'],
  [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: ['社保扣款', 'Social Security Deduction', 'Col_V'],
  [PAYROLL_KEYS.TOTAL_DEDUCTIONS]: ['扣款合计', 'Total Deductions', 'Col_W'],
  [PAYROLL_KEYS.GROSS_SALARY]: ['税前工资 Gross Salary', 'Gross Salary', '税前工资', 'Col_X'],
  [PAYROLL_KEYS.ADVANCE_SALARY]: ['预支工资', 'Advance Salary', 'Col_Y'],
  [PAYROLL_KEYS.SPOUSE_INFO]: ['夫妻', 'Spouse Tax Allowance', 'Spouse Allowance/Deduction', 'Spouse Information', 'Col_Z'],
  [PAYROLL_KEYS.CHILDREN_INFO]: ['孩子', 'Children Tax Allowance', 'Child Allowance', 'Children Information', 'Col_AA'],
  [PAYROLL_KEYS.SALARY_TAX]: ['工资税金', 'Salary Tax', 'Col_AB'],
  [PAYROLL_KEYS.NET_SALARY]: ['应发工资 Net Salary', 'Net Salary', '应发工资', 'Net Pay', 'Col_AC'],
};

export function getPayrollFieldRole(key: string): PayrollFieldAccessRole {
  if (PROFILE_READONLY_KEYS.has(key)) return 'profile_readonly';
  if (CALCULATED_READONLY_KEYS.has(key)) return 'calculated_readonly';
  return 'editable';
}

export function roundCurrency(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatCurrencyDisplay(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `$${safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function toCents(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

/**
 * Strictly parses a numeric value from Excel/Firestore/input.
 * Preserves explicit 0; returns null for empty/null/undefined/non-numeric strings.
 */
export function parseNumericValue(val: unknown): number | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? roundCurrency(val) : null;
  }
  const str = String(val).trim();
  if (str === '') return null;
  const clean = str.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(clean)) {
    return null;
  }
  const num = Number(clean);
  return Number.isFinite(num) ? roundCurrency(num) : null;
}

/**
 * Checks whether a numeric attendance/leave value is a valid 0.5-day increment
 * (e.g., 26, 25.5, 25, 24.5, 0.5, 0).
 */
export function isValidHalfDayIncrement(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  return Math.abs(value * 2 - Math.round(value * 2)) < 1e-6;
}

/**
 * Formats an attendance or leave day count cleanly without trailing ".0"
 * (e.g., 26 -> "26", 25.5 -> "25.5", 0.5 -> "0.5").
 */
export function formatAttendanceDays(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '0';
  const normalized = Math.round(value * 100) / 100;
  if (Math.abs(normalized - Math.round(normalized)) < 1e-6) {
    return String(Math.round(normalized));
  }
  return String(normalized);
}

/**
 * Validates an HR editable field string before saving/calculating.
 * Allows empty strings (saved as null), preserves explicit 0, and rejects NaN / malformed text / negative numbers.
 * When stepHalfDay is enabled, enforces 0.5-day increments (e.g., 26, 25.5, 25, 24.5).
 */
export function validateEditableFieldInput(
  raw: string,
  fieldLabel: string,
  options?: { isText?: boolean; allowNegative?: boolean; stepHalfDay?: boolean }
): { valid: boolean; value: string | number | null; error?: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { valid: true, value: null };
  }

  if (options?.isText) {
    // Fields like 夫妻 / 孩子 can be either numbers or descriptive text
    const numericCandidate = parseNumericValue(trimmed);
    if (numericCandidate !== null && !options?.allowNegative && numericCandidate < 0) {
      return { valid: false, value: null, error: `${fieldLabel} must be 0 or greater.` };
    }
    return { valid: true, value: numericCandidate !== null ? numericCandidate : trimmed };
  }

  const clean = trimmed.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(clean)) {
    return { valid: false, value: null, error: `${fieldLabel} must be a valid number.` };
  }

  const num = Number(clean);
  if (!Number.isFinite(num)) {
    return { valid: false, value: null, error: `${fieldLabel} must be a valid finite number.` };
  }
  if (!options?.allowNegative && num < 0) {
    return { valid: false, value: null, error: `${fieldLabel} cannot be negative.` };
  }
  if (options?.stepHalfDay && !isValidHalfDayIncrement(num)) {
    return {
      valid: false,
      value: null,
      error: `${fieldLabel} must be in 0.5-day increments (e.g., 26, 25.5, 25, 24.5).`,
    };
  }
  return { valid: true, value: roundCurrency(num) };
}

/**
 * Validates a Custom Allowance or Custom Deduction item input.
 * Preserves Khmer and English characters verbatim in label and description.
 */
export function validateCustomSalaryItemInput(input: {
  label: string;
  amount: string | number;
  description?: string;
}): {
  valid: boolean;
  label?: string;
  amount?: number;
  description?: string;
  error?: string;
} {
  const cleanLabel = String(input.label ?? '').trim();
  if (!cleanLabel) {
    return { valid: false, error: 'Item name is required.' };
  }
  if (cleanLabel.length > 120) {
    return { valid: false, error: 'Item name must be 120 characters or fewer.' };
  }

  const rawAmount = typeof input.amount === 'number' ? String(input.amount) : String(input.amount ?? '').trim();
  if (!rawAmount) {
    return { valid: false, error: 'Amount ($) is required.' };
  }
  const cleanAmount = rawAmount.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleanAmount)) {
    return { valid: false, error: 'Amount ($) must be a valid number.' };
  }
  const num = Number(cleanAmount);
  if (!Number.isFinite(num) || num < 0) {
    return { valid: false, error: 'Amount ($) must be 0 or greater.' };
  }

  const cleanDesc = String(input.description ?? '').trim();
  if (cleanDesc.length > 300) {
    return { valid: false, error: 'Description must be 300 characters or fewer.' };
  }

  return {
    valid: true,
    label: cleanLabel,
    amount: roundCurrency(num),
    description: cleanDesc || undefined,
  };
}

/**
 * Sanitizes and normalizes an array of CustomSalaryItem entries for storage and calculation.
 * Rejects invalid/negative entries silently or throws when strict=true.
 */
export function sanitizeCustomSalaryItems(
  rawItems: unknown,
  options?: {
    existingItems?: CustomSalaryItem[];
    nowIso?: string;
    strict?: boolean;
  }
): CustomSalaryItem[] {
  if (!Array.isArray(rawItems)) return [];
  const nowIso = options?.nowIso || new Date().toISOString();
  const existingMap = new Map<string, CustomSalaryItem>(
    (options?.existingItems || []).map((item) => [item.id, item])
  );

  const result: CustomSalaryItem[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== 'object') {
      if (options?.strict) throw new Error('Invalid custom salary item entry.');
      continue;
    }
    const obj = raw as Record<string, unknown>;
    const check = validateCustomSalaryItemInput({
      label: String(obj.label ?? ''),
      amount: typeof obj.amount === 'number' || typeof obj.amount === 'string' ? obj.amount : '',
      description: obj.description !== undefined && obj.description !== null ? String(obj.description) : '',
    });

    if (!check.valid || check.label === undefined || check.amount === undefined) {
      if (options?.strict) {
        throw new Error(check.error || 'Invalid custom salary item.');
      }
      continue;
    }

    const rawId = typeof obj.id === 'string' ? obj.id.trim() : '';
    const id = rawId || `custom_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`;
    const prev = existingMap.get(id);
    const createdAt =
      typeof obj.createdAt === 'string' && obj.createdAt.trim()
        ? obj.createdAt.trim()
        : prev?.createdAt || nowIso;
    const unchanged =
      prev &&
      prev.label === check.label &&
      prev.amount === check.amount &&
      (prev.description || undefined) === check.description;
    const updatedAt = unchanged
      ? prev.updatedAt || createdAt
      : typeof obj.updatedAt === 'string' && obj.updatedAt.trim() && !prev
      ? obj.updatedAt.trim()
      : nowIso;

    const cleanItem: CustomSalaryItem = {
      id,
      label: check.label,
      amount: check.amount,
      createdAt,
      updatedAt,
    };
    if (check.description) {
      cleanItem.description = check.description;
    }
    if (obj.systemType === 'salary_tax' || obj.systemType === 'social_security') {
      cleanItem.systemType = obj.systemType;
    }
    if (typeof obj.rateDisplay === 'string' && obj.rateDisplay.trim()) {
      cleanItem.rateDisplay = obj.rateDisplay.trim().slice(0, 40);
    }
    if (typeof obj.isManualOverride === 'boolean') {
      cleanItem.isManualOverride = obj.isManualOverride;
    }
    result.push(cleanItem);
  }
  return result;
}

/**
 * Computes exact overtime line-item total = roundCurrency(quantity * rate) without floating-point drift.
 */
export function calculateOvertimeLineTotal(quantity: number, rate: number): number {
  if (!Number.isFinite(quantity) || !Number.isFinite(rate) || quantity < 0 || rate < 0) {
    return 0;
  }
  return roundCurrency(Number((quantity * rate).toPrecision(12)));
}

/**
 * Validates an OvertimeRecord input (type, unit: 'day' | 'hour', quantity, rate).
 */
export function validateOvertimeRecordInput(input: {
  type: string;
  unit: string;
  quantity: string | number;
  rate: string | number;
}): {
  valid: boolean;
  type?: string;
  unit?: OvertimeUnit;
  quantity?: number;
  rate?: number;
  total?: number;
  error?: string;
} {
  const cleanType = String(input.type ?? '').trim();
  if (!cleanType) {
    return { valid: false, error: 'Overtime description / type is required.' };
  }
  if (cleanType.length > 120) {
    return { valid: false, error: 'Overtime description must be 120 characters or fewer.' };
  }

  const unitRaw = String(input.unit ?? '').trim().toLowerCase();
  if (unitRaw !== 'day' && unitRaw !== 'hour') {
    return { valid: false, error: 'Overtime unit must be Day or Hour.' };
  }
  const cleanUnit: OvertimeUnit = unitRaw;

  const rawQty =
    typeof input.quantity === 'number' ? String(input.quantity) : String(input.quantity ?? '').trim();
  if (!rawQty) {
    return {
      valid: false,
      error: cleanUnit === 'day' ? 'Number of overtime days is required.' : 'Number of overtime hours is required.',
    };
  }
  const cleanQtyStr = rawQty.replace(/[,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleanQtyStr)) {
    return { valid: false, error: 'Overtime quantity must be a valid number.' };
  }
  const qty = Number(cleanQtyStr);
  if (!Number.isFinite(qty) || qty <= 0) {
    return { valid: false, error: 'Overtime quantity must be greater than 0.' };
  }
  const normalizedQty = Math.round((qty + Number.EPSILON) * 10000) / 10000;

  const rawRate =
    typeof input.rate === 'number' ? String(input.rate) : String(input.rate ?? '').trim();
  if (!rawRate) {
    return {
      valid: false,
      error: cleanUnit === 'day' ? 'Overtime rate per day ($) is required.' : 'Overtime rate per hour ($) is required.',
    };
  }
  const cleanRateStr = rawRate.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(cleanRateStr)) {
    return { valid: false, error: 'Overtime rate ($) must be a valid number.' };
  }
  const rate = Number(cleanRateStr);
  if (!Number.isFinite(rate) || rate < 0) {
    return { valid: false, error: 'Overtime rate ($) cannot be negative.' };
  }
  const normalizedRate = Math.round((rate + Number.EPSILON) * 10000) / 10000;
  const total = calculateOvertimeLineTotal(normalizedQty, normalizedRate);

  return {
    valid: true,
    type: cleanType,
    unit: cleanUnit,
    quantity: normalizedQty,
    rate: normalizedRate,
    total,
  };
}

/**
 * Sanitizes and normalizes an array of OvertimeRecord items, recomputing totals authoritatively.
 */
export function sanitizeOvertimeRecords(
  rawItems: unknown,
  options?: {
    existingItems?: OvertimeRecord[];
    nowIso?: string;
    strict?: boolean;
  }
): OvertimeRecord[] {
  if (!Array.isArray(rawItems)) return [];
  const nowIso = options?.nowIso || new Date().toISOString();
  const existingMap = new Map<string, OvertimeRecord>(
    (options?.existingItems || []).map((item) => [item.id, item])
  );

  const result: OvertimeRecord[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== 'object') {
      if (options?.strict) throw new Error('Invalid overtime record entry.');
      continue;
    }
    const obj = raw as Record<string, unknown>;
    const check = validateOvertimeRecordInput({
      type: String(obj.type ?? ''),
      unit: String(obj.unit ?? ''),
      quantity:
        typeof obj.quantity === 'number' || typeof obj.quantity === 'string' ? obj.quantity : '',
      rate: typeof obj.rate === 'number' || typeof obj.rate === 'string' ? obj.rate : '',
    });

    if (
      !check.valid ||
      check.type === undefined ||
      check.unit === undefined ||
      check.quantity === undefined ||
      check.rate === undefined ||
      check.total === undefined
    ) {
      if (options?.strict) {
        throw new Error(check.error || 'Invalid overtime record entry.');
      }
      continue;
    }

    const rawId = typeof obj.id === 'string' ? obj.id.trim() : '';
    const id = rawId || `ot_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`;
    const prev = existingMap.get(id);
    const createdAt =
      typeof obj.createdAt === 'string' && obj.createdAt.trim()
        ? obj.createdAt.trim()
        : prev?.createdAt || nowIso;
    const unchanged =
      prev &&
      prev.type === check.type &&
      prev.unit === check.unit &&
      prev.quantity === check.quantity &&
      prev.rate === check.rate &&
      prev.total === check.total;
    const updatedAt = unchanged
      ? prev.updatedAt || createdAt
      : typeof obj.updatedAt === 'string' && obj.updatedAt.trim() && !prev
      ? obj.updatedAt.trim()
      : nowIso;

    result.push({
      id,
      type: check.type,
      unit: check.unit,
      quantity: check.quantity,
      rate: check.rate,
      total: check.total,
      createdAt,
      updatedAt,
    });
  }
  return result;
}

/**
 * Resolves a field value from salaryFields checking canonical key and known aliases.
 */
export function resolveSalaryFieldValue(
  fields: SalaryFieldsMap | undefined,
  canonicalKey: string
): string | number | null | undefined {
  if (!fields) return undefined;
  if (fields[canonicalKey] !== undefined && fields[canonicalKey] !== null && fields[canonicalKey] !== '') {
    return fields[canonicalKey];
  }

  const aliases = FIELD_ALIASES[canonicalKey] || [];
  for (const alias of aliases) {
    const val = fields[alias];
    if (val !== undefined && val !== null && val !== '') {
      return val;
    }
  }
  if (fields[canonicalKey] === null) return null;
  return undefined;
}

export const OPTIONAL_ALLOWANCE_KEYS = [
  PAYROLL_KEYS.HOLIDAY_PAY,
  PAYROLL_KEYS.PERFORMANCE_BONUS,
  PAYROLL_KEYS.OTHER_ALLOWANCES,
] as const;

/**
 * Returns true only when an optional allowance field has an actual numeric value
 * (including explicit 0 when present in the imported Excel template / Firestore record).
 * Missing (undefined) or empty (null / '') fields return false so they are hidden.
 */
export function isOptionalAllowanceVisible(
  fields: SalaryFieldsMap | undefined,
  canonicalKey: string
): boolean {
  const raw = resolveSalaryFieldValue(fields, canonicalKey);
  return parseNumericValue(raw) !== null;
}

/**
 * Resolves the exact column title imported from Excel when available in salaryFields,
 * falling back to the standard UI label when only the canonical key exists.
 */
export function resolveImportedColumnLabel(
  fields: SalaryFieldsMap | undefined,
  canonicalKey: string,
  fallbackLabel: string
): string {
  if (fields) {
    const aliases = FIELD_ALIASES[canonicalKey] || [];
    for (const alias of aliases) {
      if (alias === canonicalKey || /^Col_/.test(alias)) continue;
      if (alias in fields && fields[alias] !== undefined && fields[alias] !== null && fields[alias] !== '') {
        return alias;
      }
    }
  }
  return fallbackLabel;
}

export const PREDEFINED_DEDUCTION_KEYS = [
  PAYROLL_KEYS.RESERVE_FUND_DEDUCTION,
  PAYROLL_KEYS.EQUIPMENT_DEDUCTION,
  PAYROLL_KEYS.ATTENDANCE_DEDUCTION,
  PAYROLL_KEYS.BUSINESS_DEDUCTION,
  PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION,
  PAYROLL_KEYS.ADVANCE_SALARY,
  PAYROLL_KEYS.SALARY_TAX,
] as const;

/**
 * Returns true only when a predefined deduction field has an actual numeric value
 * (including explicit 0 when present in the Excel sheet / Firestore record).
 * Missing (undefined) or empty (null / '') fields return false so they are hidden.
 */
export function isDeductionFieldVisible(
  fields: SalaryFieldsMap | undefined,
  canonicalKey: string
): boolean {
  const raw = resolveSalaryFieldValue(fields, canonicalKey);
  return parseNumericValue(raw) !== null;
}

/**
 * Checks if salaryFields, custom items, or overtime records contain any component inputs used by payroll formulas.
 */
export function hasBreakdownCalculationInputs(
  fields: SalaryFieldsMap | undefined,
  customAllowances?: CustomSalaryItem[],
  customDeductions?: CustomSalaryItem[],
  overtimeRecords?: OvertimeRecord[]
): boolean {
  if (
    (customAllowances && customAllowances.length > 0) ||
    (customDeductions && customDeductions.length > 0) ||
    (overtimeRecords && overtimeRecords.length > 0)
  ) {
    return true;
  }
  if (!fields) return false;
  return NUMERIC_CALCULATION_COMPONENT_KEYS.some((key) => {
    const val = resolveSalaryFieldValue(fields, key);
    return parseNumericValue(val) !== null;
  });
}

export interface LeaveIntegrationOptions {
  enabled?: boolean;
  approvedPaidAnnualDays?: number;
  approvedOtherPaidDays?: number;
  approvedUnpaidDays?: number;
  leaveAdjustedAt?: string;
}

export interface AttendanceValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates Expected Attendance and Actual Attendance per Prime Way business rules:
 * - Expected Attendance cannot be 0 or negative (blocks calculation and asks HR to correct).
 * - Actual Attendance cannot be negative.
 * - Actual Attendance cannot exceed Expected Attendance.
 */
export function validateAttendanceValues(
  expectedAttendance: number | null,
  actualAttendance: number | null
): AttendanceValidationResult {
  if (expectedAttendance !== null && expectedAttendance <= 0) {
    return {
      valid: false,
      error:
        'Expected Attendance cannot be 0. Please correct Expected Attendance before calculating salary.',
    };
  }
  if (expectedAttendance !== null && !isValidHalfDayIncrement(expectedAttendance)) {
    return {
      valid: false,
      error: `Expected Attendance (${expectedAttendance}) must be in 0.5-day increments (e.g., 26, 25.5, 25).`,
    };
  }
  if (actualAttendance !== null && actualAttendance < 0) {
    return {
      valid: false,
      error: 'Actual Attendance cannot be negative. Please correct the attendance data.',
    };
  }
  if (actualAttendance !== null && !isValidHalfDayIncrement(actualAttendance)) {
    return {
      valid: false,
      error: `Actual Attendance (${actualAttendance}) must be in 0.5-day increments (e.g., 26, 25.5, 25, 24.5).`,
    };
  }
  if (
    expectedAttendance !== null &&
    actualAttendance !== null &&
    actualAttendance > expectedAttendance
  ) {
    return {
      valid: false,
      error: `Actual Attendance (${formatAttendanceDays(actualAttendance)}) cannot exceed Expected Attendance (${formatAttendanceDays(expectedAttendance)}). Please correct the attendance data.`,
    };
  }
  return { valid: true };
}

export interface CalculatedSalaryTotals {
  basicSalary: number | null;
  exactDailyWage: number | null;
  exactEarnedBasicSalary: number | null;
  earnedBasicSalary: number | null;
  dailyWage: number | null;
  expectedAttendance: number | null;
  actualAttendance: number | null;
  leaveDays: number | null;
  paidDays: number | null;
  unpaidDays: number | null;
  leaveSummary?: PayrollLeaveSummary;
  overtimeDays: number | null;
  overtimePay: number | null;
  overtimeRecords: OvertimeRecord[];
  overtimeRecordsTotal: number;
  totalOvertime: number;
  holidayPay: number | null;
  performanceBonus: number | null;
  otherAllowances: number | null;
  customAllowances: CustomSalaryItem[];
  customAllowancesTotal: number;
  totalAllowances: number;
  reserveFundDeduction: number | null;
  equipmentDeduction: number | null;
  attendanceDeduction: number | null;
  businessDeduction: number | null;
  socialSecurityDeduction: number | null;
  customDeductions: CustomSalaryItem[];
  customDeductionsTotal: number;
  totalDeductions: number;
  totalIncome: number;
  totalEarnings: number;
  grossSalary: number;
  advanceSalary: number | null;
  salaryTax: number | null;
  netSalary: number;
  salaryFields: SalaryFieldsMap;
  hasBreakdownInputs: boolean;
  calculationBlocked: boolean;
  calculationBlockReason?: string;
}

/**
 * Single Source of Truth for Prime Way payroll calculations:
 * - Daily Wage = Monthly Basic Salary / Expected Attendance (unrounded rate kept internally; displayed rounded to 2 decimals; overridable)
 * - Earned Basic Salary = Daily Rate × Actual Attendance (exact Monthly Basic Salary when Actual Attendance === Expected Attendance)
 * - Total Overtime = sum of structured overtime records (or imported/computed Overtime Pay when no structured records exist)
 * - Total Allowances = Holiday Pay + Performance Bonus + Other Allowances + Custom Allowances
 * - Gross Salary = Earned Basic Salary + Total Overtime + Total Allowances (never subtracts deductions)
 * - Total Deductions = Reserve Fund + Equipment + Attendance + Business + Social Security + Advance Salary + Salary Tax + Custom Deductions
 * - Net Salary = Gross Salary - Total Deductions
 */
export function calculatePayrollBreakdown(
  rawFields: SalaryFieldsMap | undefined,
  options?: {
    changedKey?: string;
    employee?: Partial<Employee>;
    customAllowances?: CustomSalaryItem[];
    customDeductions?: CustomSalaryItem[];
    overtimeRecords?: OvertimeRecord[];
    leaveIntegration?: LeaveIntegrationOptions;
    fallbackNetSalary?: number;
    forceCalculateTotals?: boolean;
  }
): CalculatedSalaryTotals {
  const fields: SalaryFieldsMap = { ...(rawFields || {}) };
  const cleanCustomAllowances = sanitizeCustomSalaryItems(options?.customAllowances);
  const cleanCustomDeductions = sanitizeCustomSalaryItems(options?.customDeductions);
  const cleanOvertimeRecords = sanitizeOvertimeRecords(options?.overtimeRecords);

  // Sync canonical keys from any alias keys so edits & calculations always read/write consistently
  for (const canonicalKey of Object.keys(FIELD_ALIASES)) {
    const existingCanonical = fields[canonicalKey];
    if (existingCanonical === undefined) {
      const resolved = resolveSalaryFieldValue(fields, canonicalKey);
      if (resolved !== undefined) {
        fields[canonicalKey] = resolved;
      }
    }
  }

  // Sync Read-Only Employee Profile fields if Employee Profile is provided
  if (options?.employee) {
    const emp = options.employee;
    if (emp.employeeName) {
      fields[PAYROLL_KEYS.NAME] = emp.employeeName;
    }
    if (emp.idNumber !== undefined && emp.idNumber.trim() !== '') {
      fields[PAYROLL_KEYS.ID_NUMBER] = emp.idNumber.trim();
    }
    const resolvedPos = emp.position || emp.department;
    if (resolvedPos) {
      fields[PAYROLL_KEYS.POSITION] = resolvedPos;
    }
    if (emp.abaAccount !== undefined && emp.abaAccount.trim() !== '') {
      fields[PAYROLL_KEYS.ABA_ACCOUNT] = emp.abaAccount.trim();
    }
    if (emp.abaAccountName !== undefined && emp.abaAccountName.trim() !== '') {
      fields[PAYROLL_KEYS.ABA_NAME] = emp.abaAccountName.trim();
    }
  }

  const basicSalary = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.BASIC_SALARY));
  let dailyWage = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.DAILY_WAGE));
  const expectedAttendance = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.EXPECTED_ATTENDANCE));
  const actualAttendance = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ACTUAL_ATTENDANCE));
  const overtimeDays = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.OVERTIME_DAYS));
  let overtimePay = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.OVERTIME_PAY));

  const overtimeRecordsCents = cleanOvertimeRecords.reduce((acc, item) => acc + toCents(item.total), 0);
  const overtimeRecordsTotal = fromCents(overtimeRecordsCents);
  const hasStructuredOvertime = cleanOvertimeRecords.length > 0;

  const changedKey = options?.changedKey;
  if (changedKey === PAYROLL_KEYS.BASIC_SALARY || changedKey === PAYROLL_KEYS.EXPECTED_ATTENDANCE) {
    if (basicSalary !== null && expectedAttendance !== null && expectedAttendance > 0) {
      dailyWage = roundCurrency(basicSalary / expectedAttendance);
      fields[PAYROLL_KEYS.DAILY_WAGE] = dailyWage;
      if (!hasStructuredOvertime && overtimeDays !== null) {
        overtimePay = roundCurrency((basicSalary / expectedAttendance) * overtimeDays);
        fields[PAYROLL_KEYS.OVERTIME_PAY] = overtimePay;
      }
    }
  } else if (!hasStructuredOvertime && changedKey === PAYROLL_KEYS.OVERTIME_DAYS) {
    if (overtimeDays === null) {
      overtimePay = null;
      fields[PAYROLL_KEYS.OVERTIME_PAY] = null;
    } else if (basicSalary !== null && expectedAttendance !== null && expectedAttendance > 0) {
      overtimePay = roundCurrency((basicSalary / expectedAttendance) * overtimeDays);
      fields[PAYROLL_KEYS.OVERTIME_PAY] = overtimePay;
    } else if (dailyWage !== null) {
      overtimePay = roundCurrency(dailyWage * overtimeDays);
      fields[PAYROLL_KEYS.OVERTIME_PAY] = overtimePay;
    }
  }

  // When structured overtimeRecords exist, they are the sole authoritative source for overtimePay (zero double-counting).
  if (hasStructuredOvertime) {
    overtimePay = overtimeRecordsTotal;
    fields[PAYROLL_KEYS.OVERTIME_PAY] = overtimeRecordsTotal;
  }

  const holidayPay = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.HOLIDAY_PAY));
  const performanceBonus = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.PERFORMANCE_BONUS));
  const otherAllowances = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.OTHER_ALLOWANCES));

  const reserveFundDeduction = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.RESERVE_FUND_DEDUCTION));
  const equipmentDeduction = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.EQUIPMENT_DEDUCTION));
  const attendanceDeduction = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ATTENDANCE_DEDUCTION));
  const businessDeduction = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.BUSINESS_DEDUCTION));
  const socialSecurityDeduction = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION));

  const advanceSalary = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ADVANCE_SALARY));
  const salaryTax = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.SALARY_TAX));

  const customAllowancesCents = cleanCustomAllowances.reduce((acc, item) => acc + toCents(item.amount), 0);
  const customDeductionsCents = cleanCustomDeductions.reduce((acc, item) => acc + toCents(item.amount), 0);
  const customAllowancesTotal = fromCents(customAllowancesCents);
  const customDeductionsTotal = fromCents(customDeductionsCents);

  const hasInputs = hasBreakdownCalculationInputs(
    fields,
    cleanCustomAllowances,
    cleanCustomDeductions,
    cleanOvertimeRecords
  );

  // Attendance-based payroll calculation (all leave days are unpaid; never double-deducted)
  const attendanceValidation = validateAttendanceValues(expectedAttendance, actualAttendance);
  const paidDays: number | null = actualAttendance;
  let leaveDays: number | null = null;
  let unpaidDays: number | null = null;
  let exactDailyWage: number | null = null;
  let exactEarnedBasicSalary: number | null = basicSalary;
  let earnedBasicSalary: number | null = basicSalary !== null ? roundCurrency(basicSalary) : null;
  const computedLeaveSummary: PayrollLeaveSummary | undefined = undefined;

  if (!attendanceValidation.valid) {
    dailyWage = null;
    exactDailyWage = null;
    exactEarnedBasicSalary = null;
    earnedBasicSalary = null;
    leaveDays = null;
    unpaidDays = null;

    const totalOvertimeCents = hasStructuredOvertime ? overtimeRecordsCents : toCents(overtimePay);
    const totalAllowancesCents =
      toCents(holidayPay) +
      toCents(performanceBonus) +
      toCents(otherAllowances) +
      customAllowancesCents;
    const totalDeductionsCents =
      toCents(reserveFundDeduction) +
      toCents(equipmentDeduction) +
      toCents(attendanceDeduction) +
      toCents(businessDeduction) +
      toCents(socialSecurityDeduction) +
      toCents(advanceSalary) +
      toCents(salaryTax) +
      customDeductionsCents;

    return {
      basicSalary,
      exactDailyWage: null,
      exactEarnedBasicSalary: null,
      earnedBasicSalary: null,
      dailyWage: null,
      expectedAttendance,
      actualAttendance,
      leaveDays: null,
      paidDays,
      unpaidDays: null,
      leaveSummary: computedLeaveSummary,
      overtimeDays,
      overtimePay,
      overtimeRecords: cleanOvertimeRecords,
      overtimeRecordsTotal,
      totalOvertime: fromCents(totalOvertimeCents),
      holidayPay,
      performanceBonus,
      otherAllowances,
      customAllowances: cleanCustomAllowances,
      customAllowancesTotal,
      totalAllowances: fromCents(totalAllowancesCents),
      reserveFundDeduction,
      equipmentDeduction,
      attendanceDeduction,
      businessDeduction,
      socialSecurityDeduction,
      customDeductions: cleanCustomDeductions,
      customDeductionsTotal,
      totalDeductions: fromCents(totalDeductionsCents),
      totalIncome: 0,
      totalEarnings: 0,
      grossSalary: 0,
      advanceSalary,
      salaryTax,
      netSalary: 0,
      salaryFields: fields,
      hasBreakdownInputs: hasInputs,
      calculationBlocked: true,
      calculationBlockReason: attendanceValidation.error,
    };
  }

  if (basicSalary !== null && expectedAttendance !== null && expectedAttendance > 0) {
    // Full precision Daily Wage = Basic Salary / Expected Attendance (always auto-calculated)
    exactDailyWage = basicSalary / expectedAttendance;
    dailyWage = roundCurrency(exactDailyWage);
    fields[PAYROLL_KEYS.DAILY_WAGE] = dailyWage;

    if (actualAttendance !== null) {
      if (Math.abs(actualAttendance - expectedAttendance) < 0.0001) {
        exactEarnedBasicSalary = basicSalary;
        earnedBasicSalary = roundCurrency(basicSalary);
      } else {
        exactEarnedBasicSalary = exactDailyWage * actualAttendance;
        earnedBasicSalary = roundCurrency(exactEarnedBasicSalary);
      }
      leaveDays = Math.round(Math.max(0, expectedAttendance - actualAttendance) * 2) / 2;
      unpaidDays = leaveDays;
    } else {
      exactEarnedBasicSalary = basicSalary;
      earnedBasicSalary = roundCurrency(basicSalary);
    }
  } else if (expectedAttendance !== null && actualAttendance !== null) {
    leaveDays = Math.round(Math.max(0, expectedAttendance - actualAttendance) * 2) / 2;
    unpaidDays = leaveDays;
  }

  if (!hasInputs && !options?.forceCalculateTotals && options?.fallbackNetSalary !== undefined) {
    const existingGross = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.GROSS_SALARY));
    const existingAllowances = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.TOTAL_ALLOWANCES));
    const existingDeductions = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.TOTAL_DEDUCTIONS));
    const preservedNet = roundCurrency(options.fallbackNetSalary);

    return {
      basicSalary,
      exactDailyWage,
      exactEarnedBasicSalary,
      earnedBasicSalary,
      dailyWage,
      expectedAttendance,
      actualAttendance,
      leaveDays,
      paidDays,
      unpaidDays,
      overtimeDays,
      overtimePay,
      overtimeRecords: cleanOvertimeRecords,
      overtimeRecordsTotal: 0,
      totalOvertime: overtimePay ?? 0,
      holidayPay,
      performanceBonus,
      otherAllowances,
      customAllowances: cleanCustomAllowances,
      customAllowancesTotal: 0,
      totalAllowances: existingAllowances ?? 0,
      reserveFundDeduction,
      equipmentDeduction,
      attendanceDeduction,
      businessDeduction,
      socialSecurityDeduction,
      customDeductions: cleanCustomDeductions,
      customDeductionsTotal: 0,
      totalDeductions: existingDeductions ?? 0,
      totalIncome: existingGross ?? preservedNet,
      totalEarnings: existingGross ?? preservedNet,
      grossSalary: existingGross ?? preservedNet,
      advanceSalary,
      salaryTax,
      netSalary: preservedNet,
      salaryFields: fields,
      hasBreakdownInputs: false,
      calculationBlocked: false,
    };
  }

  // Full-precision intermediate calculations; round only at display/currency boundary
  const exactOvertimeTotal = hasStructuredOvertime
    ? fromCents(overtimeRecordsCents)
    : (overtimePay ?? 0);
  const exactAllowancesTotal =
    (holidayPay ?? 0) +
    (performanceBonus ?? 0) +
    (otherAllowances ?? 0) +
    fromCents(customAllowancesCents);

  // Total Deductions includes all configured deduction items once (no unpaid-leave double deduction)
  const exactDeductionsTotal =
    (reserveFundDeduction ?? 0) +
    (equipmentDeduction ?? 0) +
    (attendanceDeduction ?? 0) +
    (businessDeduction ?? 0) +
    (socialSecurityDeduction ?? 0) +
    (advanceSalary ?? 0) +
    (salaryTax ?? 0) +
    fromCents(customDeductionsCents);

  const exactEffectiveBasic = exactEarnedBasicSalary ?? (basicSalary ?? 0);
  const exactTotalIncome = exactEffectiveBasic + exactOvertimeTotal + exactAllowancesTotal;
  const exactNetSalary = exactTotalIncome - exactDeductionsTotal;

  const totalOvertime = roundCurrency(exactOvertimeTotal);
  const totalAllowances = roundCurrency(exactAllowancesTotal);
  const totalDeductions = roundCurrency(exactDeductionsTotal);
  const totalIncome = roundCurrency(exactTotalIncome);
  const grossSalary = totalIncome;
  const netSalary = roundCurrency(exactNetSalary);

  fields[PAYROLL_KEYS.TOTAL_ALLOWANCES] = totalAllowances;
  fields[PAYROLL_KEYS.TOTAL_DEDUCTIONS] = totalDeductions;
  fields[PAYROLL_KEYS.GROSS_SALARY] = grossSalary;
  fields[PAYROLL_KEYS.NET_SALARY] = netSalary;

  for (const calcKey of CALCULATED_READONLY_KEYS) {
    const computedVal = fields[calcKey];
    for (const alias of FIELD_ALIASES[calcKey] || []) {
      if (alias !== calcKey && !/^Col_/.test(alias) && alias in fields) {
        fields[alias] = computedVal;
      }
    }
  }

  return {
    basicSalary,
    exactDailyWage,
    exactEarnedBasicSalary,
    earnedBasicSalary,
    dailyWage,
    expectedAttendance,
    actualAttendance,
    leaveDays,
    paidDays,
    unpaidDays,
    leaveSummary: computedLeaveSummary,
    overtimeDays,
    overtimePay,
    overtimeRecords: cleanOvertimeRecords,
    overtimeRecordsTotal,
    totalOvertime,
    holidayPay,
    performanceBonus,
    otherAllowances,
    customAllowances: cleanCustomAllowances,
    customAllowancesTotal,
    totalAllowances,
    reserveFundDeduction,
    equipmentDeduction,
    attendanceDeduction,
    businessDeduction,
    socialSecurityDeduction,
    customDeductions: cleanCustomDeductions,
    customDeductionsTotal,
    totalDeductions,
    totalIncome,
    totalEarnings: totalIncome,
    grossSalary,
    advanceSalary,
    salaryTax,
    netSalary,
    salaryFields: fields,
    hasBreakdownInputs: hasInputs,
    calculationBlocked: false,
  };
}

/**
 * Merges newly imported payroll records with existing records while protecting
 * confirmed and locked payroll records from accidental overwrite.
 */
export function mergeImportedPayrollRecords(
  existingRecords: PayrollRecord[],
  incomingRecords: PayrollRecord[]
): {
  recordsToWrite: PayrollRecord[];
  mergedRecords: PayrollRecord[];
  skippedLockedIds: string[];
} {
  const existingById = new Map<string, PayrollRecord>();
  for (const rec of existingRecords) {
    const key = rec.payrollRecordId || rec.id || `${rec.payrollMonth}_${rec.employeeId}`;
    existingById.set(key, rec);
  }

  const recordsToWrite: PayrollRecord[] = [];
  const mergedMap = new Map<string, PayrollRecord>(existingById);
  const skippedLockedIds: string[] = [];

  for (const incoming of incomingRecords) {
    const key =
      incoming.payrollRecordId || incoming.id || `${incoming.payrollMonth}_${incoming.employeeId}`;
    const existing = existingById.get(key);
    if (
      existing &&
      (existing.confirmationStatus === 'confirmed' || existing.confirmationStatus === 'locked')
    ) {
      skippedLockedIds.push(key);
      continue;
    }
    recordsToWrite.push(incoming);
    mergedMap.set(key, incoming);
  }

  return {
    recordsToWrite,
    mergedRecords: Array.from(mergedMap.values()),
    skippedLockedIds,
  };
}

/**
 * Syncs read-only Employee Profile fields onto an existing PayrollRecord without modifying salary amounts.
 */
export function buildSyncedProfileUpdateForRecord(
  record: PayrollRecord,
  employee: Partial<Employee>,
  bindingStatus?: PayrollRecord['telegramBindingStatus']
): Partial<PayrollRecord> {
  const nextFields: SalaryFieldsMap = { ...(record.salaryFields || {}) };
  if (employee.employeeName) {
    nextFields[PAYROLL_KEYS.NAME] = employee.employeeName;
  }
  if (employee.idNumber !== undefined) {
    const cleanIdNum = employee.idNumber.trim();
    if (cleanIdNum) {
      nextFields[PAYROLL_KEYS.ID_NUMBER] = cleanIdNum;
    }
  }
  const resolvedPosition = employee.position || employee.department || record.position || record.department || 'Staff';
  nextFields[PAYROLL_KEYS.POSITION] = resolvedPosition;

  if (employee.abaAccount !== undefined) {
    const cleanAba = employee.abaAccount.trim();
    if (cleanAba) nextFields[PAYROLL_KEYS.ABA_ACCOUNT] = cleanAba;
  }
  if (employee.abaAccountName !== undefined) {
    const cleanAbaName = employee.abaAccountName.trim();
    if (cleanAbaName) nextFields[PAYROLL_KEYS.ABA_NAME] = cleanAbaName;
  }

  const update: Partial<PayrollRecord> = {
    employeeName: employee.employeeName || record.employeeName,
    position: resolvedPosition,
    department: resolvedPosition,
    salaryFields: nextFields,
  };

  if (employee.telegramUsername !== undefined) {
    update.telegramUsername = employee.telegramUsername;
  }
  if (employee.telegramChatId !== undefined) {
    update.telegramChatId = employee.telegramChatId;
    if (bindingStatus) {
      update.telegramBindingStatus = bindingStatus;
    }
  }

  return update;
}

function formatAuditFieldVal(val: unknown): string {
  if (val === undefined || val === null || val === '') return '(empty)';
  return String(val);
}

function diffCustomItemList(
  categoryLabel: string,
  beforeItems: CustomSalaryItem[] | undefined,
  afterItems: CustomSalaryItem[] | undefined
): string[] {
  const prev = beforeItems || [];
  const next = afterItems || [];
  const prevMap = new Map(prev.map((item) => [item.id, item]));
  const nextMap = new Map(next.map((item) => [item.id, item]));
  const diffs: string[] = [];

  for (const item of next) {
    const oldItem = prevMap.get(item.id);
    if (!oldItem) {
      diffs.push(`+${categoryLabel} "${item.label}": $${item.amount.toFixed(2)}`);
    } else if (
      oldItem.label !== item.label ||
      oldItem.amount !== item.amount ||
      (oldItem.description || '') !== (item.description || '')
    ) {
      diffs.push(
        `~${categoryLabel} "${oldItem.label}" ($${oldItem.amount.toFixed(2)}) -> "${item.label}" ($${item.amount.toFixed(2)})`
      );
    }
  }

  for (const oldItem of prev) {
    if (!nextMap.has(oldItem.id)) {
      diffs.push(`-${categoryLabel} "${oldItem.label}": $${oldItem.amount.toFixed(2)}`);
    }
  }

  return diffs;
}

function diffOvertimeRecordList(
  beforeItems: OvertimeRecord[] | undefined,
  afterItems: OvertimeRecord[] | undefined
): string[] {
  const prev = beforeItems || [];
  const next = afterItems || [];
  const prevMap = new Map(prev.map((item) => [item.id, item]));
  const nextMap = new Map(next.map((item) => [item.id, item]));
  const diffs: string[] = [];

  for (const item of next) {
    const oldItem = prevMap.get(item.id);
    const unitShort = item.unit === 'day' ? 'day' : 'hr';
    if (!oldItem) {
      diffs.push(
        `+Overtime "${item.type}" (${item.quantity} ${unitShort} × $${item.rate.toFixed(2)}): $${item.total.toFixed(2)}`
      );
    } else if (
      oldItem.type !== item.type ||
      oldItem.unit !== item.unit ||
      oldItem.quantity !== item.quantity ||
      oldItem.rate !== item.rate ||
      oldItem.total !== item.total
    ) {
      const oldUnitShort = oldItem.unit === 'day' ? 'day' : 'hr';
      diffs.push(
        `~Overtime "${oldItem.type}" (${oldItem.quantity} ${oldUnitShort} × $${oldItem.rate.toFixed(2)} = $${oldItem.total.toFixed(2)}) -> "${item.type}" (${item.quantity} ${unitShort} × $${item.rate.toFixed(2)} = $${item.total.toFixed(2)})`
      );
    }
  }

  for (const oldItem of prev) {
    if (!nextMap.has(oldItem.id)) {
      const oldUnitShort = oldItem.unit === 'day' ? 'day' : 'hr';
      diffs.push(
        `-Overtime "${oldItem.type}" (${oldItem.quantity} ${oldUnitShort} × $${oldItem.rate.toFixed(2)}): $${oldItem.total.toFixed(2)}`
      );
    }
  }

  return diffs;
}

/**
 * Builds a structured audit log description capturing user, timestamp, payroll period,
 * employee ID, and exact changed fields (including custom allowances/deductions, overtime & unlock events).
 */
export function buildPayrollAuditDiff(
  before: PayrollRecord,
  after: Partial<PayrollRecord>,
  adminEmail: string,
  timestampIso: string = new Date().toISOString()
): string {
  const changes: string[] = [];

  if (after.unlockReason) {
    changes.push(`Unlocked for correction (${after.unlockReason})`);
  }
  if (after.netSalary !== undefined && after.netSalary !== before.netSalary) {
    changes.push(`Net Salary: $${(before.netSalary ?? 0).toFixed(2)} -> $${after.netSalary.toFixed(2)}`);
  }
  if (after.confirmationStatus !== undefined && after.confirmationStatus !== before.confirmationStatus) {
    changes.push(`Confirmation Status: ${before.confirmationStatus} -> ${after.confirmationStatus}`);
  }
  if (after.telegramUsername !== undefined && after.telegramUsername !== (before.telegramUsername || '')) {
    changes.push(`Telegram Username: ${formatAuditFieldVal(before.telegramUsername)} -> ${formatAuditFieldVal(after.telegramUsername)}`);
  }
  if (after.telegramChatId !== undefined && after.telegramChatId !== (before.telegramChatId || '')) {
    changes.push(`Telegram Chat ID: ${formatAuditFieldVal(before.telegramChatId)} -> ${formatAuditFieldVal(after.telegramChatId)}`);
  }
  if (after.disputeRemark !== undefined && after.disputeRemark !== before.disputeRemark) {
    changes.push(`Dispute Remark: ${formatAuditFieldVal(before.disputeRemark)} -> ${formatAuditFieldVal(after.disputeRemark)}`);
  }

  if (after.salaryFields) {
    const beforeFields = before.salaryFields || {};
    const afterFields = after.salaryFields;
    const allKeys = Array.from(new Set([...Object.keys(beforeFields), ...Object.keys(afterFields)]));
    for (const key of allKeys) {
      if (key === 'Net Pay') continue;
      const oldVal = beforeFields[key] ?? null;
      const newVal = afterFields[key] ?? null;
      if (oldVal !== newVal) {
        changes.push(`${key}: ${formatAuditFieldVal(oldVal)} -> ${formatAuditFieldVal(newVal)}`);
      }
    }
  }

  if (after.customAllowances !== undefined) {
    changes.push(...diffCustomItemList('Custom Allowance', before.customAllowances, after.customAllowances));
  }
  if (after.customDeductions !== undefined) {
    changes.push(...diffCustomItemList('Custom Deduction', before.customDeductions, after.customDeductions));
  }
  if (after.overtimeRecords !== undefined) {
    changes.push(...diffOvertimeRecordList(before.overtimeRecords, after.overtimeRecords));
  }

  const changedSummary = changes.length > 0 ? changes.join('; ') : 'No field changes';
  return `Updated salary breakdown for ${before.employeeId} (${before.payrollMonth}) by ${adminEmail} at ${timestampIso} | Changed fields: ${changedSummary}`;
}
