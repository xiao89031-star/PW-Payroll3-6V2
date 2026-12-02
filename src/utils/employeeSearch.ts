import { Employee, Language, PayrollRecord } from '../types';

/**
 * Normalizes strings cleanly for case-insensitive, Unicode-friendly search
 * across English, Chinese, and Khmer text.
 */
function normalizeSearchText(val?: string | null): string {
  return String(val || '').normalize('NFC').trim().toLowerCase();
}

export function normalizeEmployeeIdKey(employeeId?: string | null): string {
  return String(employeeId || '').trim().toUpperCase();
}

/**
 * Filters employees dynamically by Employee Name, Employee ID (full or partial),
 * or Position (with department fallback).
 */
export function filterEmployeesByQuery(employees: Employee[], rawQuery: string): Employee[] {
  const query = normalizeSearchText(rawQuery);
  if (!query) {
    return employees;
  }

  return employees.filter((emp) => {
    const id = normalizeSearchText(emp.employeeId);
    const name = normalizeSearchText(emp.employeeName);
    const position = normalizeSearchText(emp.position || emp.department);
    const department = normalizeSearchText(emp.department);

    return (
      id.includes(query) ||
      name.includes(query) ||
      position.includes(query) ||
      department.includes(query)
    );
  });
}

/**
 * Formats an employee option label consistently:
 * {EmployeeID} - {Name} ({Position})
 */
export function formatEmployeeSearchOption(
  emp: Pick<Employee, 'employeeId' | 'employeeName' | 'position' | 'department'>
): string {
  const pos = (emp.position || emp.department || 'Staff').trim();
  return `${emp.employeeId} - ${emp.employeeName} (${pos})`;
}

/**
 * Returns the set of normalized Employee IDs that already have a salary record
 * in the specified payroll month (strictly scoped to `monthId`).
 */
export function getAddedEmployeeIdsForMonth(
  records: ReadonlyArray<Pick<PayrollRecord, 'employeeId' | 'payrollMonth'>>,
  monthId: string | null | undefined
): Set<string> {
  const targetMonth = String(monthId || '').trim();
  const added = new Set<string>();
  if (!targetMonth) return added;

  for (const rec of records) {
    if (String(rec.payrollMonth || '').trim() === targetMonth) {
      const normId = normalizeEmployeeIdKey(rec.employeeId);
      if (normId) added.add(normId);
    }
  }
  return added;
}

/**
 * Returns true if the given employee already has a salary record in the active month.
 */
export function isEmployeeAddedInMonth(
  employeeId: string,
  addedEmployeeIds: ReadonlySet<string>
): boolean {
  const normId = normalizeEmployeeIdKey(employeeId);
  if (!normId) return false;
  return addedEmployeeIds.has(normId);
}

/**
 * Toggles an employee inside a multi-selection array.
 * Disabled (already-added) employees are strictly ignored and can never be selected.
 */
export function toggleSelectedEmployeeId(
  selectedIds: readonly string[],
  employeeId: string,
  addedEmployeeIds: ReadonlySet<string>
): string[] {
  const normId = normalizeEmployeeIdKey(employeeId);
  if (!normId || addedEmployeeIds.has(normId)) {
    return [...selectedIds];
  }

  const exists = selectedIds.some((id) => normalizeEmployeeIdKey(id) === normId);
  if (exists) {
    return selectedIds.filter((id) => normalizeEmployeeIdKey(id) !== normId);
  }
  return [...selectedIds, employeeId.trim()];
}

/**
 * Removes an employee ID from the current selection list.
 */
export function removeSelectedEmployeeId(
  selectedIds: readonly string[],
  employeeId: string
): string[] {
  const normId = normalizeEmployeeIdKey(employeeId);
  return selectedIds.filter((id) => normalizeEmployeeIdKey(id) !== normId);
}

/**
 * Localized hover tooltip text for disabled employees who already exist in the active month.
 */
export function getAlreadyAddedTooltipText(language: Language): string {
  return language === 'zh'
    ? '该员工已添加到本月工资列表。'
    : "Already added to this month's payroll.";
}

export interface BatchPayrollSelectionValidation {
  valid: boolean;
  uniqueEmployeeIds: string[];
  duplicateEmployeeIds: string[];
  error?: string;
}

/**
 * Validates a batch of selected Employee IDs for a target Payroll Month against existing records,
 * enforcing unique (Employee ID + Payroll Month) before persistence.
 */
export function validateNewPayrollRecordBatch(
  selectedEmployeeIds: readonly string[],
  monthId: string,
  existingRecords: ReadonlyArray<Pick<PayrollRecord, 'employeeId' | 'payrollMonth'>>,
  language: Language = 'en'
): BatchPayrollSelectionValidation {
  const cleanMonth = String(monthId || '').trim();
  if (!cleanMonth) {
    return {
      valid: false,
      uniqueEmployeeIds: [],
      duplicateEmployeeIds: [],
      error:
        language === 'zh' ? '请先选择有效的工资月份。' : 'Please select a valid payroll month.',
    };
  }

  const addedInMonth = getAddedEmployeeIdsForMonth(existingRecords, cleanMonth);
  const seenInBatch = new Set<string>();
  const uniqueEmployeeIds: string[] = [];
  const duplicateEmployeeIds: string[] = [];

  for (const rawId of selectedEmployeeIds) {
    const trimmed = String(rawId || '').trim();
    const norm = normalizeEmployeeIdKey(trimmed);
    if (!norm) continue;

    if (addedInMonth.has(norm)) {
      if (!duplicateEmployeeIds.includes(trimmed)) {
        duplicateEmployeeIds.push(trimmed);
      }
      continue;
    }

    if (seenInBatch.has(norm)) {
      if (!duplicateEmployeeIds.includes(trimmed)) {
        duplicateEmployeeIds.push(trimmed);
      }
      continue;
    }

    seenInBatch.add(norm);
    uniqueEmployeeIds.push(trimmed);
  }

  if (duplicateEmployeeIds.length > 0) {
    const idList = duplicateEmployeeIds.join(', ');
    return {
      valid: false,
      uniqueEmployeeIds,
      duplicateEmployeeIds,
      error:
        language === 'zh'
          ? `检测到重复薪资记录：员工 ${idList} 已存在于 ${cleanMonth} 工资列表中，不能重复添加。`
          : `Duplicate salary record blocked: Employee(s) ${idList} already exist in ${cleanMonth} payroll.`,
    };
  }

  if (uniqueEmployeeIds.length === 0) {
    return {
      valid: false,
      uniqueEmployeeIds: [],
      duplicateEmployeeIds: [],
      error:
        language === 'zh'
          ? '请至少选择一名尚未添加到本月工资表的员工。'
          : 'Please select at least one available employee from the directory.',
    };
  }

  return {
    valid: true,
    uniqueEmployeeIds,
    duplicateEmployeeIds: [],
  };
}
