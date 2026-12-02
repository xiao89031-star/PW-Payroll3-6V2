import * as XLSX from 'xlsx';
import { Employee, EmployeeStatus } from '../types';
import { isValidIsoCalendarDate } from './employeePayload';

export const EMPLOYEE_EXPORT_HEADERS = [
  'Employee ID',
  'Employee Name',
  'ID / Passport No.',
  'Position',
  'Employment Start Date',
  'Employee Group',
  'Telegram Username',
  'Telegram Chat ID',
  'ABA Account',
  'ABA Account Name',
  'Status',
] as const;

export type EmployeeExportHeader = (typeof EMPLOYEE_EXPORT_HEADERS)[number];

export type EmployeeExportRow = Record<EmployeeExportHeader, string>;

export interface ParsedEmployeeImportResult {
  validEmployees: Omit<Employee, 'id'>[];
  skippedDuplicates: string[];
  invalidRowCount: number;
  totalRows: number;
}

const HEADER_ALIASES: Record<keyof {
  employeeId: string;
  employeeName: string;
  idNumber: string;
  position: string;
  department: string;
  employmentStartDate: string;
  employeeGroup: string;
  telegramUsername: string;
  telegramChatId: string;
  abaAccount: string;
  abaAccountName: string;
  status: string;
}, string[]> = {
  employeeId: ['employee id', 'emp id', 'employee_id', 'emp_id', 'id', 'staff id', '工号', '员工工号'],
  employeeName: ['employee name', 'employee_name', 'full name', 'name', 'staff name', '姓名', '员工姓名'],
  idNumber: ['id / passport no.', 'id / passport no', 'id/passport no.', 'id/passport', 'id number', 'id_number', 'passport', 'passport no', '证件号', '身份证号', '护照号'],
  position: ['position', 'job title', 'title', 'role', '职位', '岗位'],
  department: ['department', 'dept', '部门'],
  employmentStartDate: ['employment start date', 'start date', 'hire date', 'join date', 'employment_start_date', '入职日期'],
  employeeGroup: ['employee group', 'group', 'team', 'employee_group', '员工分组', '分组'],
  telegramUsername: ['telegram username', 'telegram @username', 'telegram', 'telegram_username', 'telegram 用户名'],
  telegramChatId: ['telegram chat id', 'chat id', 'telegram_chat_id', 'tg chat id'],
  abaAccount: ['aba account', 'aba account number', 'account number', 'aba_account', 'bank account', 'aba 银行账号', '银行账号'],
  abaAccountName: ['aba account name', 'account name', 'aba_account_name', 'bank account name', 'aba 开户姓名', '开户姓名'],
  status: ['status', 'employee status', '状态', '员工状态'],
};

function normalizeHeaderKey(key: string): string {
  return key.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function getRowField(normalizedRow: Map<string, unknown>, aliases: string[]): unknown {
  for (const alias of aliases) {
    if (normalizedRow.has(alias)) {
      const value = normalizedRow.get(alias);
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        return value;
      }
    }
  }
  return '';
}

function toTrimmedString(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return String(value).trim();
  }
  return String(value).trim();
}

/**
 * Converts Excel serial date numbers, Date objects, or YYYY-MM-DD / YYYY/M/D strings
 * into a strict ISO YYYY-MM-DD calendar date if valid, otherwise undefined.
 */
export function normalizeImportDate(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const yyyy = raw.getUTCFullYear();
    const mm = String(raw.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(raw.getUTCDate()).padStart(2, '0');
    const iso = `${yyyy}-${mm}-${dd}`;
    return isValidIsoCalendarDate(iso) ? iso : undefined;
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1000 && raw < 100000) {
    // Excel 1900 date system epoch (accounting for Excel's 1900 leap-year offset for serial >= 60)
    const utcDate = new Date(Date.UTC(1899, 11, 30) + Math.floor(raw) * 86_400_000);
    if (!Number.isNaN(utcDate.getTime())) {
      const yyyy = String(utcDate.getUTCFullYear()).padStart(4, '0');
      const mm = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(utcDate.getUTCDate()).padStart(2, '0');
      const iso = `${yyyy}-${mm}-${dd}`;
      return isValidIsoCalendarDate(iso) ? iso : undefined;
    }
    return undefined;
  }

  const str = String(raw).trim();
  if (!str) return undefined;

  // Handle pure numeric string that looks like an Excel serial date (e.g. "45366")
  if (/^\d{5}$/.test(str)) {
    return normalizeImportDate(Number(str));
  }

  // Handle YYYY-MM-DD or YYYY/M/D
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s].*)?$/.exec(str);
  if (match) {
    const iso = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
    return isValidIsoCalendarDate(iso) ? iso : undefined;
  }

  return undefined;
}

function normalizeImportStatus(raw: unknown): EmployeeStatus {
  const val = toTrimmedString(raw).toLowerCase();
  if (
    val === 'inactive' ||
    val === 'resigned' ||
    val === 'terminated' ||
    val === 'disabled' ||
    val === '离职' ||
    val === '已离职'
  ) {
    return 'inactive';
  }
  return 'active';
}

/**
 * Maps Employee records into standardized export rows suitable for Excel and CSV.
 */
export function buildEmployeeExportRows(employees: Employee[]): EmployeeExportRow[] {
  return employees.map((emp) => ({
    'Employee ID': emp.employeeId || '',
    'Employee Name': emp.employeeName || '',
    'ID / Passport No.': emp.idNumber || '',
    'Position': emp.position || emp.department || '',
    'Employment Start Date': emp.employmentStartDate || '',
    'Employee Group': emp.employeeGroup || '',
    'Telegram Username': emp.telegramUsername || '',
    'Telegram Chat ID': emp.telegramChatId || '',
    'ABA Account': emp.abaAccount || '',
    'ABA Account Name': emp.abaAccountName || '',
    'Status': emp.status === 'inactive' ? 'Inactive' : 'Active',
  }));
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Builds a UTF-8 with BOM CSV string so Khmer and Chinese characters render cleanly in Excel.
 */
export function buildEmployeeCsvContent(employees: Employee[]): string {
  const rows = buildEmployeeExportRows(employees);
  const headerLine = EMPLOYEE_EXPORT_HEADERS.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = rows.map((row) =>
    EMPLOYEE_EXPORT_HEADERS.map((header) => escapeCsvCell(row[header] ?? '')).join(',')
  );
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

/**
 * Builds an XLSX Workbook with formatted column widths (exports a ready-to-fill header template when empty).
 */
export function buildEmployeeWorkbook(employees: Employee[]): XLSX.WorkBook {
  const rows = buildEmployeeExportRows(employees);
  const ws = XLSX.utils.json_to_sheet(rows, {
    header: [...EMPLOYEE_EXPORT_HEADERS],
  });

  ws['!cols'] = [
    { wch: 15 }, // Employee ID
    { wch: 28 }, // Employee Name
    { wch: 18 }, // ID / Passport No.
    { wch: 24 }, // Position
    { wch: 20 }, // Employment Start Date
    { wch: 18 }, // Employee Group
    { wch: 20 }, // Telegram Username
    { wch: 18 }, // Telegram Chat ID
    { wch: 18 }, // ABA Account
    { wch: 24 }, // ABA Account Name
    { wch: 12 }, // Status
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Employees');
  return wb;
}

export function exportEmployeesToExcel(employees: Employee[], filename?: string): string {
  const dateTag = new Date().toISOString().slice(0, 10);
  const finalName = filename || `Employee_Directory_${dateTag}.xlsx`;
  const wb = buildEmployeeWorkbook(employees);
  XLSX.writeFile(wb, finalName);
  return finalName;
}

export function exportEmployeesToCSV(employees: Employee[], filename?: string): string {
  const dateTag = new Date().toISOString().slice(0, 10);
  const finalName = filename || `Employee_Directory_${dateTag}.csv`;
  const csvContent = buildEmployeeCsvContent(employees);
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = finalName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return finalName;
}

/**
 * Parses a raw CSV or Excel ArrayBuffer into JSON rows while preserving UTF-8 characters (Khmer/Chinese).
 */
export function parseEmployeeSpreadsheetBuffer(
  buffer: ArrayBuffer,
  fileName: string
): Record<string, unknown>[] {
  const lower = fileName.toLowerCase();
  let workbook: XLSX.WorkBook;

  if (lower.endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer)).replace(/^\uFEFF/, '');
    workbook = XLSX.read(text, { type: 'string', raw: true });
  } else {
    workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
  }

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = workbook.Sheets[firstSheetName];
  if (!sheet) return [];

  return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
}

/**
 * Validates, normalizes, and deduplicates parsed spreadsheet rows into Firestore-safe Employee creation payloads.
 */
export function parseEmployeeImportRows(
  rawRows: Record<string, unknown>[],
  existingEmployeeIds: Iterable<string> = [],
  nowIso: string = new Date().toISOString()
): ParsedEmployeeImportResult {
  const seenIds = new Set<string>();
  for (const id of existingEmployeeIds) {
    const norm = String(id || '').trim().toUpperCase();
    if (norm) seenIds.add(norm);
  }

  const validEmployees: Omit<Employee, 'id'>[] = [];
  const skippedDuplicates: string[] = [];
  let invalidRowCount = 0;

  for (const rawRow of rawRows) {
    const normalizedRow = new Map<string, unknown>();
    for (const [k, v] of Object.entries(rawRow)) {
      normalizedRow.set(normalizeHeaderKey(k), v);
    }

    const empId = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.employeeId)).toUpperCase();
    const empName = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.employeeName));

    // Skip completely empty trailing rows silently
    const hasAnyValue = Array.from(normalizedRow.values()).some((v) => toTrimmedString(v) !== '');
    if (!hasAnyValue) {
      continue;
    }

    if (!empId || !empName) {
      invalidRowCount++;
      continue;
    }

    if (seenIds.has(empId)) {
      skippedDuplicates.push(empId);
      continue;
    }

    seenIds.add(empId);

    const posRaw = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.position));
    const deptRaw = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.department));
    const position = posRaw || deptRaw || 'Staff';
    const department = deptRaw || position;

    const idNumber = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.idNumber));
    const employmentStartDate = normalizeImportDate(
      getRowField(normalizedRow, HEADER_ALIASES.employmentStartDate)
    );
    const employeeGroup = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.employeeGroup));
    const telegramUsername = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.telegramUsername));
    const telegramChatId = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.telegramChatId));
    const abaAccount = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.abaAccount));
    const abaAccountNameRaw = toTrimmedString(getRowField(normalizedRow, HEADER_ALIASES.abaAccountName));
    const abaAccountName = (abaAccountNameRaw || empName).toUpperCase();
    const status = normalizeImportStatus(getRowField(normalizedRow, HEADER_ALIASES.status));

    const employee: Omit<Employee, 'id'> = {
      employeeId: empId,
      employeeName: empName,
      position,
      department,
      telegramUsername,
      telegramChatId,
      abaAccount,
      abaAccountName,
      status,
      createdDate: nowIso,
      updatedDate: nowIso,
      ...(idNumber ? { idNumber } : {}),
      ...(employmentStartDate ? { employmentStartDate } : {}),
      ...(employeeGroup ? { employeeGroup } : {}),
    };

    validEmployees.push(employee);
  }

  return {
    validEmployees,
    skippedDuplicates,
    invalidRowCount,
    totalRows: validEmployees.length + skippedDuplicates.length + invalidRowCount,
  };
}
