import * as XLSX from 'xlsx';
import { Employee, ParsedSalaryRow, PayrollRecord, TelegramBindingStatus } from '../types';
import {
  PAYROLL_KEYS,
  PayrollFieldAccessRole,
  calculatePayrollBreakdown,
  getPayrollFieldRole,
} from './payrollCalculator';

export interface ParseOptions {
  headerRowIndex?: number;
  useColsBtoAC?: boolean;
}

export interface SalaryColumnDef {
  col: string;
  colIndex: number;
  key: string;
  labelZh: string;
  labelEn: string;
  category: 'basic' | 'attendance' | 'earnings' | 'deductions' | 'summary' | 'telegram' | 'identifier';
  fieldRole: PayrollFieldAccessRole;
  isAmount?: boolean;
  isText?: boolean;
}

/**
 * Standard salary columns defined from B to AE.
 * Columns B to AC: 28 original salary fields
 * Column AD: Telegram Username
 * Column AE: Employee ID
 */
export const STANDARD_SALARY_COLUMNS: SalaryColumnDef[] = [
  { col: 'B', colIndex: 1, key: '姓名', labelZh: '姓名', labelEn: 'Name', category: 'basic', fieldRole: 'profile_readonly', isText: true },
  { col: 'C', colIndex: 2, key: '证件号', labelZh: '证件号', labelEn: 'ID / Passport No.', category: 'basic', fieldRole: 'profile_readonly', isText: true },
  { col: 'D', colIndex: 3, key: '岗位', labelZh: '岗位', labelEn: 'Position', category: 'basic', fieldRole: 'profile_readonly', isText: true },
  { col: 'E', colIndex: 4, key: '休假规则', labelZh: '休假规则', labelEn: 'Leave Rules', category: 'basic', fieldRole: 'editable', isText: true },
  { col: 'F', colIndex: 5, key: 'ABA账户', labelZh: 'ABA账户', labelEn: 'ABA Account', category: 'basic', fieldRole: 'profile_readonly', isText: true },
  { col: 'G', colIndex: 6, key: 'ABA名称', labelZh: 'ABA名称', labelEn: 'ABA Account Name', category: 'basic', fieldRole: 'profile_readonly', isText: true },
  { col: 'H', colIndex: 7, key: '基本工资', labelZh: '基本工资', labelEn: 'Basic Salary', category: 'earnings', fieldRole: 'editable', isAmount: true },
  { col: 'I', colIndex: 8, key: '日均工资', labelZh: '日均工资', labelEn: 'Daily Wage', category: 'attendance', fieldRole: 'editable', isAmount: true },
  { col: 'J', colIndex: 9, key: '应出勤', labelZh: '应出勤', labelEn: 'Expected Attendance Days', category: 'attendance', fieldRole: 'editable' },
  { col: 'K', colIndex: 10, key: '实际出勤', labelZh: '实际出勤', labelEn: 'Actual Attendance Days', category: 'attendance', fieldRole: 'editable' },
  { col: 'L', colIndex: 11, key: '加班天数', labelZh: '加班天数', labelEn: 'Overtime Days', category: 'attendance', fieldRole: 'editable' },
  { col: 'M', colIndex: 12, key: '加班工资', labelZh: '加班工资', labelEn: 'Overtime Pay', category: 'earnings', fieldRole: 'editable', isAmount: true },
  { col: 'N', colIndex: 13, key: '节假日薪资', labelZh: '节假日薪资', labelEn: 'Holiday Pay', category: 'earnings', fieldRole: 'editable', isAmount: true },
  { col: 'O', colIndex: 14, key: '业绩奖励', labelZh: '业绩奖励', labelEn: 'Performance Bonus', category: 'earnings', fieldRole: 'editable', isAmount: true },
  { col: 'P', colIndex: 15, key: '其他补贴', labelZh: '其他补贴', labelEn: 'Other Allowances', category: 'earnings', fieldRole: 'editable', isAmount: true },
  { col: 'Q', colIndex: 16, key: '补贴合计', labelZh: '补贴合计', labelEn: 'Total Allowances', category: 'earnings', fieldRole: 'calculated_readonly', isAmount: true },
  { col: 'R', colIndex: 17, key: '备用金扣款', labelZh: '备用金扣款', labelEn: 'Reserve Fund Deduction', category: 'deductions', fieldRole: 'editable', isAmount: true },
  { col: 'S', colIndex: 18, key: '装备扣款', labelZh: '装备扣款', labelEn: 'Equipment Deduction', category: 'deductions', fieldRole: 'editable', isAmount: true },
  { col: 'T', colIndex: 19, key: '考勤扣款', labelZh: '考勤扣款', labelEn: 'Attendance Deduction', category: 'deductions', fieldRole: 'editable', isAmount: true },
  { col: 'U', colIndex: 20, key: '业务扣款', labelZh: '业务扣款', labelEn: 'Business Deduction', category: 'deductions', fieldRole: 'editable', isAmount: true },
  { col: 'V', colIndex: 21, key: '社保扣款', labelZh: '社保扣款', labelEn: 'Social Security Deduction', category: 'deductions', fieldRole: 'editable', isAmount: true },
  { col: 'W', colIndex: 22, key: '扣款合计', labelZh: '扣款合计', labelEn: 'Total Deductions', category: 'deductions', fieldRole: 'calculated_readonly', isAmount: true },
  { col: 'X', colIndex: 23, key: '税前工资 Gross Salary', labelZh: '税前工资 Gross Salary', labelEn: 'Gross Salary', category: 'summary', fieldRole: 'calculated_readonly', isAmount: true },
  { col: 'Y', colIndex: 24, key: '预支工资', labelZh: '预支工资', labelEn: 'Advance Salary', category: 'deductions', fieldRole: 'editable', isAmount: true },
  { col: 'Z', colIndex: 25, key: '夫妻', labelZh: '夫妻', labelEn: 'Spouse Tax Allowance', category: 'deductions', fieldRole: 'editable', isText: true },
  { col: 'AA', colIndex: 26, key: '孩子', labelZh: '孩子', labelEn: 'Children Tax Allowance', category: 'deductions', fieldRole: 'editable', isText: true },
  { col: 'AB', colIndex: 27, key: '工资税金', labelZh: '工资税金', labelEn: 'Salary Tax', category: 'deductions', fieldRole: 'editable', isAmount: true },
  { col: 'AC', colIndex: 28, key: '应发工资 Net Salary', labelZh: '应发工资 Net Salary', labelEn: 'Net Salary', category: 'summary', fieldRole: 'calculated_readonly', isAmount: true },
  { col: 'AD', colIndex: 29, key: 'Telegram Username', labelZh: 'Telegram 用户名', labelEn: 'Telegram Username', category: 'telegram', fieldRole: 'editable', isText: true },
  { col: 'AE', colIndex: 30, key: 'Employee ID', labelZh: '员工工号', labelEn: 'Employee ID', category: 'identifier', fieldRole: 'profile_readonly', isText: true },
];

/**
 * Validates Telegram Chat ID and determines employee binding status.
 * Requirement 1:
 * - Private user Chat ID must be numeric string (positive integer, 5-15 digits).
 * - Never send salary info to a group (negative numbers are group chats).
 * - Returns 'registered' | 'invalid_chat_id' | 'not_registered'.
 */
export function getTelegramBindingStatus(chatId?: string | null): TelegramBindingStatus {
  if (!chatId || !String(chatId).trim()) {
    return 'not_registered';
  }
  const clean = String(chatId).trim();
  // Private Telegram user IDs are positive integers 5-15 digits long
  if (/^\d{5,15}$/.test(clean)) {
    return 'registered';
  }
  return 'invalid_chat_id';
}

/**
 * Normalizes salary numbers: preserves exact decimals, handles "$1,250.50", handles "0" as explicit 0.
 * Returns null if cell is genuinely empty / whitespace only.
 */
export function parseSalaryNumber(val: unknown): number | null {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return isNaN(val) ? null : Math.round(val * 100) / 100;
  }
  const str = String(val).trim();
  if (str === '') return null;
  const cleanStr = str.replace(/[$,\s]/g, '');
  if (cleanStr === '') return null;
  const num = parseFloat(cleanStr);
  return isNaN(num) ? null : Math.round(num * 100) / 100;
}

/**
 * Auto-detects the header row from a 2D sheet array (0-indexed).
 */
export function detectHeaderRow(rows: unknown[][]): number {
  if (!rows || rows.length === 0) return 0;

  const headerKeywords = [
    'id', 'empid', 'employee id', 'no', 'code', 'emp',
    'name', 'employee name', 'dept', 'department',
    'salary', 'basic', 'net', 'pay', 'allowance', 'bonus',
    '工号', '姓名', '部门', '职位', '薪资', '实发', '底薪',
    '应发工资', '基本工资', 'telegram', 'ល.រ', 'ឈ្មោះ', 'ប្រាក់ខែ', 'ផ្នែក'
  ];

  let bestRowIndex = 0;
  let maxScore = -1;

  for (let r = 0; r < Math.min(rows.length, 12); r++) {
    const row = rows[r];
    if (!row || row.length === 0) continue;

    let score = 0;
    for (let c = 0; c < row.length; c++) {
      const cellVal = String(row[c] || '').toLowerCase().trim();
      if (!cellVal) continue;
      for (const kw of headerKeywords) {
        if (cellVal.includes(kw)) {
          score += 2;
          break;
        }
      }
    }

    if (score > maxScore) {
      maxScore = score;
      bestRowIndex = r;
    }
  }

  return bestRowIndex;
}

export type PayrollFileFormat = 'xlsx' | 'xls' | 'csv' | 'unsupported';

export interface PayrollSheetValidationResult {
  rows: ParsedSalaryRow[];
  fileErrors: string[];
  hasErrors: boolean;
}

/**
 * Auto-detects supported payroll upload format (.xlsx, .xls, .csv) from file name / MIME type.
 */
export function detectPayrollFileFormat(fileName: string, mimeType?: string): PayrollFileFormat {
  const cleanName = (fileName || '').trim().toLowerCase();
  if (cleanName.endsWith('.xlsx')) return 'xlsx';
  if (cleanName.endsWith('.xls')) return 'xls';
  if (cleanName.endsWith('.csv')) return 'csv';

  const cleanMime = (mimeType || '').trim().toLowerCase();
  if (cleanMime === 'text/csv' || cleanMime === 'application/csv' || cleanMime === 'text/x-csv') {
    return 'csv';
  }
  if (cleanMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return 'xlsx';
  }
  if (cleanMime === 'application/vnd.ms-excel') {
    return 'xls';
  }
  return 'unsupported';
}

/**
 * Parses an RFC 4180 CSV string into a 2D array of string cells.
 * Strips UTF-8 BOM if present and handles quoted fields, commas, quotes (""), and CRLF/LF newlines.
 */
export function parseCSVToRows(csvText: string): string[][] {
  if (!csvText) return [];
  const cleanText = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];

    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell);
      currentCell = '';
    } else if (ch === '\r') {
      if (cleanText[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else if (ch === '\n') {
      currentRow.push(currentCell);
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell !== '' || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  // Drop trailing completely empty rows
  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell.trim() === '')) {
    rows.pop();
  }

  return rows;
}

const NUMERIC_SALARY_KEYS = new Set<string>([
  ...STANDARD_SALARY_COLUMNS.filter((c) => !c.isText).flatMap((c) => [
    c.key.toLowerCase(),
    c.labelZh.toLowerCase(),
    c.labelEn.toLowerCase(),
  ]),
  'basic salary',
  'daily wage',
  'expected attendance',
  'expected attendance days',
  'actual attendance',
  'actual attendance days',
  'overtime days',
  'overtime pay',
  'holiday pay',
  'performance bonus',
  'other allowances',
  'total allowances',
  'reserve fund deduction',
  'equipment deduction',
  'attendance deduction',
  'business deduction',
  'social security deduction',
  'total deductions',
  'gross salary',
  'advance salary',
  'salary tax',
  'net salary',
  'net pay',
  'net salary (usd)',
  'net pay (usd)',
  '基本工资',
  '日均工资',
  '应出勤',
  '实际出勤',
  '加班天数',
  '加班工资',
  '节假日薪资',
  '业绩奖励',
  '其他补贴',
  '补贴合计',
  '备用金扣款',
  '装备扣款',
  '考勤扣款',
  '业务扣款',
  '社保扣款',
  '扣款合计',
  '税前工资',
  '预支工资',
  '工资税金',
  '应发工资',
  '实发工资',
]);

function isNumericSalaryColumn(headerTitle: string): boolean {
  const norm = headerTitle.trim().toLowerCase();
  if (!norm) return false;
  if (NUMERIC_SALARY_KEYS.has(norm)) return true;
  // Also match composite headers like "应发工资 Net Salary" or "Net Salary (USD)"
  for (const key of NUMERIC_SALARY_KEYS) {
    if (norm === key || norm.startsWith(`${key} `) || norm.endsWith(` ${key}`)) {
      return true;
    }
  }
  return false;
}

function isStrictNumericString(raw: string): boolean {
  const clean = raw.replace(/[$,\s]/g, '');
  return /^-?\d+(\.\d+)?$/.test(clean);
}

interface ExtractedHeaderAnalysis {
  headers: { colIndex: number; title: string }[];
  empIdColIdx: number;
  empNameColIdx: number;
  tgUsernameColIdx: number;
  netSalaryColIdx: number;
  deptColIdx: number;
  hasEmployeeIdColumn: boolean;
  hasCoreSalaryColumn: boolean;
}

function analyzeSalaryHeaders(rows: unknown[][], headerRowIndex: number): ExtractedHeaderAnalysis {
  const rawHeaderRow = rows[headerRowIndex] || [];

  let maxSheetCols = rawHeaderRow.length;
  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    if (rows[r] && rows[r].length > maxSheetCols) {
      maxSheetCols = rows[r].length;
    }
  }

  const col0Str =
    rawHeaderRow[0] !== undefined && rawHeaderRow[0] !== null ? String(rawHeaderRow[0]).trim() : '';
  const col1Str =
    rawHeaderRow[1] !== undefined && rawHeaderRow[1] !== null ? String(rawHeaderRow[1]).trim() : '';
  const isCol0BlankOrRowIndex =
    col0Str === '' ||
    (/^(no\.?|#|序号|ល\.រ)$/i.test(col0Str) && /姓名|name|employee\s*name/i.test(col1Str));
  const startCol = isCol0BlankOrRowIndex ? 1 : 0;

  const headers: { colIndex: number; title: string }[] = [];

  for (let c = startCol; c < maxSheetCols; c++) {
    const rawVal = rawHeaderRow[c];
    let title =
      rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== ''
        ? String(rawVal).trim()
        : '';

    if (!title) {
      let hasDataInCol = false;
      for (let r = headerRowIndex + 1; r < rows.length; r++) {
        const cell = rows[r]?.[c];
        if (cell !== undefined && cell !== null && String(cell).trim() !== '') {
          hasDataInCol = true;
          break;
        }
      }
      if (!hasDataInCol) {
        continue;
      }
      const stdCol = STANDARD_SALARY_COLUMNS.find((sc) => sc.colIndex === c);
      title = stdCol ? stdCol.key : `Col_${XLSX.utils.encode_col(c)}`;
    }
    headers.push({ colIndex: c, title });
  }

  let empIdColIdx = -1;
  let empNameColIdx = -1;
  let tgUsernameColIdx = -1;
  let netSalaryColIdx = -1;
  let deptColIdx = -1;
  let hasBasicSalaryColumn = false;

  // Prefer dedicated Col AE (30), Col AD (29), Col AC (28), Col B (1) when present with matching header
  const colAE = headers.find((h) => h.colIndex === 30);
  if (colAE && /employee\s*id|emp\s*id|empid|员工工号|工号|^id$/i.test(colAE.title)) {
    empIdColIdx = 30;
  }

  const colAD = headers.find((h) => h.colIndex === 29);
  if (colAD && /telegram|tg|username|用户/i.test(colAD.title)) {
    tgUsernameColIdx = 29;
  }

  const colAC = headers.find((h) => h.colIndex === 28);
  if (colAC && /应发|net|salary|实发/i.test(colAC.title)) {
    netSalaryColIdx = 28;
  }

  const colB = headers.find((h) => h.colIndex === 1);
  if (
    colB &&
    /姓名|name/i.test(colB.title) &&
    !/aba|account|telegram|username/i.test(colB.title)
  ) {
    empNameColIdx = 1;
  }

  // Fallback scanner across all headers (supports CSV / custom column order)
  for (const h of headers) {
    const lower = h.title.toLowerCase();
    if (
      empIdColIdx === -1 &&
      (lower.includes('employee id') ||
        lower.includes('emp id') ||
        lower.includes('emp_id') ||
        lower.includes('empid') ||
        lower.includes('工号') ||
        lower === 'id')
    ) {
      empIdColIdx = h.colIndex;
    }
    if (
      empNameColIdx === -1 &&
      (lower.includes('name') || lower.includes('姓名') || lower.includes('ឈ្មោះ')) &&
      !lower.includes('aba') &&
      !lower.includes('account') &&
      !lower.includes('telegram') &&
      !lower.includes('username')
    ) {
      empNameColIdx = h.colIndex;
    }
    if (
      tgUsernameColIdx === -1 &&
      (lower.includes('telegram username') || lower.includes('tg') || lower === 'username' || lower.includes('telegram 用户名'))
    ) {
      tgUsernameColIdx = h.colIndex;
    }
    if (
      netSalaryColIdx === -1 &&
      (lower.includes('应发工资') || lower.includes('net salary') || lower.includes('net pay') || lower.includes('实发'))
    ) {
      netSalaryColIdx = h.colIndex;
    }
    if (
      lower.includes('基本工资') ||
      lower.includes('basic salary') ||
      lower.includes('base salary')
    ) {
      hasBasicSalaryColumn = true;
    }
    if (
      deptColIdx === -1 &&
      (lower.includes('position') ||
        lower.includes('pos') ||
        lower.includes('岗位') ||
        lower.includes('职位') ||
        lower.includes('dept') ||
        lower.includes('department') ||
        lower.includes('部门'))
    ) {
      deptColIdx = h.colIndex;
    }
  }

  const hasEmployeeIdColumn = empIdColIdx !== -1;
  const hasCoreSalaryColumn = netSalaryColIdx !== -1 || hasBasicSalaryColumn;

  if (empNameColIdx === -1 && headers.length > 0) {
    empNameColIdx = empIdColIdx === 0 ? 1 : 0;
  }
  if (tgUsernameColIdx === -1 && rawHeaderRow.length > 29 && colAD) {
    tgUsernameColIdx = 29;
  }
  if (netSalaryColIdx === -1 && rawHeaderRow.length > 28 && colAC) {
    netSalaryColIdx = 28;
  }

  return {
    headers,
    empIdColIdx,
    empNameColIdx,
    tgUsernameColIdx,
    netSalaryColIdx,
    deptColIdx,
    hasEmployeeIdColumn,
    hasCoreSalaryColumn,
  };
}

/**
 * Validates and parses a 2D sheet array (from Excel or CSV), returning both
 * file-level validation errors (e.g. missing required columns / empty data) and row-level results.
 */
export function validateAndParsePayrollSheet(
  rows: unknown[][],
  headerRowIndex: number,
  existingEmployees: Employee[]
): PayrollSheetValidationResult {
  const fileErrors: string[] = [];

  if (!rows || rows.length === 0) {
    fileErrors.push('The uploaded file is empty and contains no rows.');
    return { rows: [], fileErrors, hasErrors: true };
  }

  const hasDataRowsBelowHeader = rows
    .slice(headerRowIndex + 1)
    .some((row) => row && row.some((cell) => cell !== undefined && cell !== null && String(cell).trim() !== ''));

  if (!hasDataRowsBelowHeader) {
    fileErrors.push('No payroll data rows found below the selected header row.');
    return { rows: [], fileErrors, hasErrors: true };
  }

  const headerInfo = analyzeSalaryHeaders(rows, headerRowIndex);

  if (!headerInfo.hasEmployeeIdColumn) {
    fileErrors.push('Missing required column: Employee ID (Col AE or "Employee ID" header).');
  }
  if (!headerInfo.hasCoreSalaryColumn) {
    fileErrors.push('Missing required salary column: "Basic Salary" (基本工资) or "Net Salary" (应发工资 Net Salary).');
  }

  const parsedRows = parseSalaryRows(rows, headerRowIndex, existingEmployees);
  const hasErrors = fileErrors.length > 0 || parsedRows.length === 0 || parsedRows.some((r) => !r.isValid);

  return {
    rows: parsedRows,
    fileErrors,
    hasErrors,
  };
}

/**
 * Parses a 2D array of rows extracted from an Excel or CSV sheet.
 * Supports Columns B to AE (Column AD: Telegram Username, Column AE: Employee ID)
 * as well as CSV files starting from Column A.
 */
export function parseSalaryRows(
  rows: unknown[][],
  headerRowIndex: number,
  existingEmployees: Employee[]
): ParsedSalaryRow[] {
  if (!rows || rows.length <= headerRowIndex + 1) {
    return [];
  }

  const {
    headers,
    empIdColIdx,
    empNameColIdx,
    tgUsernameColIdx,
    netSalaryColIdx,
    deptColIdx,
  } = analyzeSalaryHeaders(rows, headerRowIndex);

  // Pre-index existing employees by normalized employeeId
  const empMap = new Map<string, Employee>();
  for (const emp of existingEmployees) {
    if (emp.employeeId) {
      empMap.set(emp.employeeId.trim().toUpperCase(), emp);
    }
  }

  const seenEmployeeIds = new Map<string, number>();
  const result: ParsedSalaryRow[] = [];

  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length === 0) continue;

    const hasAnyData = row.some((cell) => cell !== undefined && cell !== null && String(cell).trim() !== '');
    if (!hasAnyData) continue;

    const fields: Record<string, string | number | null> = {};
    const validationErrors: string[] = [];
    let rawEmpId = '';
    let rawEmpName = '';
    let rawTgUsername = '';
    let rawDept = '';
    let calculatedNet = 0;

    // Check Column AE first when Employee ID header sits at AE (30), else detected column
    if (
      empIdColIdx === 30 &&
      row[30] !== undefined &&
      row[30] !== null &&
      String(row[30]).trim() !== ''
    ) {
      rawEmpId = String(row[30]).trim();
    } else if (empIdColIdx !== -1 && row[empIdColIdx] !== undefined && row[empIdColIdx] !== null) {
      rawEmpId = String(row[empIdColIdx]).trim();
    }

    // Check Column AD when Telegram Username sits at AD (29), else detected column
    if (
      tgUsernameColIdx === 29 &&
      row[29] !== undefined &&
      row[29] !== null &&
      String(row[29]).trim() !== ''
    ) {
      rawTgUsername = String(row[29]).trim();
    } else if (tgUsernameColIdx !== -1 && row[tgUsernameColIdx] !== undefined && row[tgUsernameColIdx] !== null) {
      rawTgUsername = String(row[tgUsernameColIdx]).trim();
    }

    // Read all fields & validate numeric salary/attendance columns
    for (const h of headers) {
      const cellVal = row[h.colIndex];
      if (cellVal === undefined || cellVal === null || String(cellVal).trim() === '') {
        fields[h.title] = null;
      } else {
        const rawStr = String(cellVal).trim();
        const expectsNumeric = isNumericSalaryColumn(h.title);
        if (expectsNumeric) {
          if (typeof cellVal === 'number') {
            if (Number.isFinite(cellVal)) {
              fields[h.title] = Math.round(cellVal * 100) / 100;
            } else {
              fields[h.title] = null;
              validationErrors.push(`Invalid numeric value '${rawStr}' in '${h.title}'`);
            }
          } else if (isStrictNumericString(rawStr)) {
            const parsedNum = parseSalaryNumber(rawStr);
            fields[h.title] = parsedNum;
          } else {
            fields[h.title] = rawStr;
            validationErrors.push(`Invalid numeric value '${rawStr}' in '${h.title}'`);
          }
        } else {
          const parsedNum = parseSalaryNumber(cellVal);
          if (parsedNum !== null && (typeof cellVal === 'number' || isStrictNumericString(rawStr))) {
            fields[h.title] = parsedNum;
          } else {
            fields[h.title] = rawStr;
          }
        }
      }

      if (h.colIndex === empNameColIdx && cellVal !== undefined && cellVal !== null) {
        rawEmpName = String(cellVal).trim();
      }
      if (h.colIndex === deptColIdx && cellVal !== undefined && cellVal !== null) {
        rawDept = String(cellVal).trim();
      }
      if (h.colIndex === netSalaryColIdx && cellVal !== undefined && cellVal !== null) {
        if (typeof cellVal === 'number' && Number.isFinite(cellVal)) {
          calculatedNet = Math.round(cellVal * 100) / 100;
        } else if (isStrictNumericString(String(cellVal).trim())) {
          const num = parseSalaryNumber(cellVal);
          if (num !== null) calculatedNet = num;
        }
      }
    }

    // If net salary column wasn't explicitly found, scan for net salary field
    if (
      calculatedNet === 0 &&
      (fields['应发工资 Net Salary'] !== undefined ||
        fields['应发工资'] !== undefined ||
        fields['Net Salary'] !== undefined)
    ) {
      const candidate = fields['应发工资 Net Salary'] ?? fields['应发工资'] ?? fields['Net Salary'];
      if (typeof candidate === 'number') {
        calculatedNet = candidate;
      } else if (typeof candidate === 'string' && isStrictNumericString(candidate)) {
        const netVal = parseSalaryNumber(candidate);
        if (netVal !== null) calculatedNet = netVal;
      }
    }

    // Validation
    if (!rawEmpId) {
      validationErrors.push('Missing Employee ID');
    } else {
      const normId = rawEmpId.toUpperCase();
      const firstSeenRow = seenEmployeeIds.get(normId);
      if (firstSeenRow !== undefined) {
        validationErrors.push(`Duplicate Employee ID '${rawEmpId}' (already appeared in row ${firstSeenRow})`);
      } else {
        seenEmployeeIds.set(normId, r + 1);
      }
    }

    const matchedEmployee = rawEmpId ? empMap.get(rawEmpId.toUpperCase()) : undefined;
    if (rawEmpId && !matchedEmployee) {
      validationErrors.push(`Employee ID '${rawEmpId}' not found in Employee Directory`);
    }

    const telegramChatId = matchedEmployee?.telegramChatId || '';
    const bindingStatus = getTelegramBindingStatus(telegramChatId);
    const resolvedTgUsername = rawTgUsername || matchedEmployee?.telegramUsername || '';
    const resolvedPosition = matchedEmployee
      ? matchedEmployee.position || matchedEmployee.department || 'Staff'
      : rawDept || 'Staff';

    // Reconcile calculated totals and Employee Profile fields via the centralized calculator
    const reconciled = calculatePayrollBreakdown(fields, {
      employee: matchedEmployee,
      fallbackNetSalary: calculatedNet,
    });

    result.push({
      rowNumber: r + 1,
      employeeId: rawEmpId,
      employeeName: matchedEmployee ? matchedEmployee.employeeName : rawEmpName || 'Unknown',
      position: resolvedPosition,
      department: resolvedPosition,
      telegramUsername: resolvedTgUsername,
      telegramBindingStatus: bindingStatus,
      netSalary: reconciled.netSalary,
      fields: reconciled.salaryFields,
      matchedEmployee,
      validationErrors,
      isValid: validationErrors.length === 0,
    });
  }

  return result;
}

/**
 * Creates sample salary sheet with columns B to AE.
 */
export function generateSampleSalaryRows(): unknown[][] {
  const headerRow: string[] = ['']; // Col A empty
  for (let c = 1; c <= 30; c++) {
    const colDef = STANDARD_SALARY_COLUMNS.find(sc => sc.colIndex === c);
    headerRow.push(colDef ? colDef.key : `Col_${c}`);
  }

  const sampleRows: unknown[][] = [
    headerRow,
    [
      '', // Col A
      'Sokha Meng (សុខា)', // B: 姓名
      'KHM-00192837', // C: 证件号
      'Senior Engineer', // D: 岗位
      'Standard (18 days)', // E: 休假规则
      '001 234 567', // F: ABA账户
      'SOKHA MENG', // G: ABA名称
      2200.0, // H: 基本工资
      100.0, // I: 日均工资 (2200 / 22)
      22, // J: 应出勤
      22, // K: 实际出勤
      2, // L: 加班天数
      200.0, // M: 加班工资 (2200 / 22 * 2)
      0, // N: 节假日薪资
      150.0, // O: 业绩奖励
      50.0, // P: 其他补贴
      200.0, // Q: 补贴合计 (N + O + P)
      0, // R: 备用金扣款
      0, // S: 装备扣款
      0, // T: 考勤扣款
      0, // U: 业务扣款
      50.0, // V: 社保扣款
      149.5, // W: 扣款合计 (R + S + T + U + V + Y + AB)
      2600.0, // X: 税前工资 Gross Salary (H + M + Q)
      0, // Y: 预支工资
      0, // Z: 夫妻
      0, // AA: 孩子
      99.5, // AB: 工资税金
      2450.5, // AC: 应发工资 Net Salary (X - W)
      '@sokha_dev', // AD: Telegram Username
      'EMP001', // AE: Employee ID
    ],
    [
      '', // Col A
      'Li Wei (李伟)', // B: 姓名
      'CHN-99887766', // C: 证件号
      'Product Lead', // D: 岗位
      'Standard (18 days)', // E: 休假规则
      '002 987 654', // F: ABA账户
      'LI WEI', // G: ABA名称
      2000.0, // H: 基本工资
      90.91, // I: 日均工资 (2000 / 22)
      22, // J: 应出勤
      22, // K: 实际出勤
      0, // L: 加班天数
      0, // M: 加班工资
      0, // N: 节假日薪资
      200.0, // O: 业绩奖励
      80.0, // P: 其他补贴
      280.0, // Q: 补贴合计 (N + O + P)
      0, // R: 备用金扣款
      0, // S: 装备扣款
      0, // T: 考勤扣款
      0, // U: 业务扣款
      50.0, // V: 社保扣款
      130.0, // W: 扣款合计 (R + S + T + U + V + Y + AB)
      2280.0, // X: 税前工资 Gross Salary (H + M + Q)
      0, // Y: 预支工资
      0, // Z: 夫妻
      0, // AA: 孩子
      80.0, // AB: 工资税金
      2150.0, // AC: 应发工资 Net Salary (X - W)
      '@liwei_pdm', // AD: Telegram Username
      'EMP002', // AE: Employee ID
    ],
  ];

  return sampleRows;
}

/**
 * Escapes a single cell value for standard CSV formatting (RFC 4180).
 */
export function escapeCSVCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function collectCustomItemHeaders(records: PayrollRecord[]): {
  allowanceLabels: string[];
  deductionLabels: string[];
} {
  const allowanceSet = new Set<string>();
  const deductionSet = new Set<string>();
  records.forEach((rec) => {
    (rec.customAllowances || []).forEach((item) => {
      if (item.label && item.label.trim()) allowanceSet.add(item.label.trim());
    });
    (rec.customDeductions || []).forEach((item) => {
      if (item.label && item.label.trim()) deductionSet.add(item.label.trim());
    });
  });
  return {
    allowanceLabels: Array.from(allowanceSet),
    deductionLabels: Array.from(deductionSet),
  };
}

function sumCustomItemsByLabel(
  items: { label: string; amount: number }[] | undefined,
  targetLabel: string
): number | '' {
  if (!items || items.length === 0) return '';
  let found = false;
  let total = 0;
  for (const item of items) {
    if (item.label.trim() === targetLabel) {
      found = true;
      total += item.amount || 0;
    }
  }
  return found ? Math.round(total * 100) / 100 : '';
}

/**
 * Generates an RFC 4180 compliant CSV string representing payroll records.
 */
export function generatePayrollCSVString(records: PayrollRecord[]): string {
  if (!records || records.length === 0) return '';

  const allFieldKeys = new Set<string>();
  records.forEach(rec => {
    if (rec.salaryFields) {
      Object.keys(rec.salaryFields).forEach(k => allFieldKeys.add(k));
    }
  });

  const { allowanceLabels, deductionLabels } = collectCustomItemHeaders(records);
  const customAllowanceCols = allowanceLabels.map((lbl) => ({
    header: `Allowance: ${lbl}`,
    label: lbl,
  }));
  const customDeductionCols = deductionLabels.map((lbl) => ({
    header: `Deduction: ${lbl}`,
    label: lbl,
  }));

  const baseHeaders = [
    'Employee ID',
    'Employee Name',
    'Position',
    'Telegram Username',
    'Telegram Chat ID',
    'Telegram Binding Status',
    'Net Salary (USD)',
    'Message Status',
    'Confirmation Status',
  ];

  const hasAnyOvertimeRecords = records.some(
    (rec) => rec.overtimeRecords && rec.overtimeRecords.length > 0
  );

  const extraHeaders = Array.from(allFieldKeys).filter(
    k =>
      !baseHeaders.includes(k) &&
      k !== 'Overtime Breakdown' &&
      k !== 'Total Overtime (USD)' &&
      !customAllowanceCols.some((c) => c.header === k) &&
      !customDeductionCols.some((c) => c.header === k)
  );
  const allHeaders = [
    ...baseHeaders,
    ...extraHeaders,
    ...(hasAnyOvertimeRecords ? ['Overtime Breakdown', 'Total Overtime (USD)'] : []),
    ...customAllowanceCols.map((c) => c.header),
    ...customDeductionCols.map((c) => c.header),
  ];

  const resolveExportNetSalary = (
    rec: PayrollRecord,
    reconciled: ReturnType<typeof calculatePayrollBreakdown>
  ): number => {
    if (reconciled.hasBreakdownInputs && !reconciled.calculationBlocked) {
      return reconciled.netSalary;
    }
    return typeof rec.netSalary === 'number' ? rec.netSalary : reconciled.netSalary;
  };

  const formatOvertimeSummary = (rec: PayrollRecord): string => {
    if (!rec.overtimeRecords || rec.overtimeRecords.length === 0) return '';
    return rec.overtimeRecords
      .map((ot) => {
        const unitLbl = ot.unit === 'day' ? (ot.quantity === 1 ? 'Day' : 'Days') : (ot.quantity === 1 ? 'Hour' : 'Hours');
        return `${ot.type}: ${Number(ot.quantity)} ${unitLbl} x $${ot.rate.toFixed(2)} = $${ot.total.toFixed(2)}`;
      })
      .join(' | ');
  };

  const headerLine = allHeaders.map(escapeCSVCell).join(',');

  const rows = records.map(rec => {
    const reconciled = calculatePayrollBreakdown(rec.salaryFields, {
      customAllowances: rec.customAllowances,
      customDeductions: rec.customDeductions,
      overtimeRecords: rec.overtimeRecords,
      fallbackNetSalary: rec.netSalary,
    });
    const exportNetSalary = resolveExportNetSalary(rec, reconciled);
    const rowValues: unknown[] = [
      rec.employeeId,
      rec.employeeName,
      rec.position || rec.department || 'N/A',
      rec.telegramUsername || '',
      rec.telegramChatId || '',
      rec.telegramBindingStatus || getTelegramBindingStatus(rec.telegramChatId),
      exportNetSalary.toFixed(2),
      rec.messageStatus || 'not_sent',
      rec.confirmationStatus,
    ];

    extraHeaders.forEach(key => {
      const val = reconciled.salaryFields[key];
      rowValues.push(val !== null && val !== undefined ? val : '');
    });

    if (hasAnyOvertimeRecords) {
      rowValues.push(formatOvertimeSummary(rec));
      rowValues.push(reconciled.totalOvertime.toFixed(2));
    }

    customAllowanceCols.forEach((col) => {
      const val = sumCustomItemsByLabel(reconciled.customAllowances, col.label);
      rowValues.push(val !== '' ? val.toFixed(2) : '');
    });

    customDeductionCols.forEach((col) => {
      const val = sumCustomItemsByLabel(reconciled.customDeductions, col.label);
      rowValues.push(val !== '' ? val.toFixed(2) : '');
    });

    return rowValues.map(escapeCSVCell).join(',');
  });

  return [headerLine, ...rows].join('\r\n');
}

/**
 * Exports current monthly payroll records to an Excel .xlsx workbook.
 */
export function exportPayrollToExcel(monthTitle: string, records: PayrollRecord[]): void {
  const allFieldKeys = new Set<string>();
  records.forEach(rec => {
    if (rec.salaryFields) {
      Object.keys(rec.salaryFields).forEach(k => allFieldKeys.add(k));
    }
  });
  const { allowanceLabels, deductionLabels } = collectCustomItemHeaders(records);
  const hasAnyOvertimeRecords = records.some(
    (rec) => rec.overtimeRecords && rec.overtimeRecords.length > 0
  );

  const exportData = records.map(rec => {
    const reconciled = calculatePayrollBreakdown(rec.salaryFields, {
      customAllowances: rec.customAllowances,
      customDeductions: rec.customDeductions,
      overtimeRecords: rec.overtimeRecords,
      fallbackNetSalary: rec.netSalary,
    });
    const exportNetSalary =
      reconciled.hasBreakdownInputs && !reconciled.calculationBlocked
        ? reconciled.netSalary
        : typeof rec.netSalary === 'number'
        ? rec.netSalary
        : reconciled.netSalary;
    const rowObj: Record<string, unknown> = {
      'Employee ID': rec.employeeId,
      'Employee Name': rec.employeeName,
      'Position': rec.position || rec.department || 'N/A',
      'Telegram Username': rec.telegramUsername || '',
      'Telegram Chat ID': rec.telegramChatId || '',
      'Telegram Binding Status': rec.telegramBindingStatus || getTelegramBindingStatus(rec.telegramChatId),
      'Net Salary (USD)': exportNetSalary,
      'Message Status': rec.messageStatus || 'not_sent',
      'Confirmation Status': rec.confirmationStatus,
    };

    allFieldKeys.forEach(key => {
      if (!(key in rowObj)) {
        const val = reconciled.salaryFields[key];
        rowObj[key] = val !== null && val !== undefined ? val : '';
      }
    });

    if (hasAnyOvertimeRecords && !('Overtime Breakdown' in rowObj)) {
      rowObj['Overtime Breakdown'] = (rec.overtimeRecords || [])
        .map((ot) => {
          const unitLbl = ot.unit === 'day' ? (ot.quantity === 1 ? 'Day' : 'Days') : (ot.quantity === 1 ? 'Hour' : 'Hours');
          return `${ot.type}: ${Number(ot.quantity)} ${unitLbl} x $${ot.rate.toFixed(2)} = $${ot.total.toFixed(2)}`;
        })
        .join(' | ');
      rowObj['Total Overtime (USD)'] = reconciled.totalOvertime;
    }

    allowanceLabels.forEach((lbl) => {
      const colName = `Allowance: ${lbl}`;
      if (!(colName in rowObj)) {
        rowObj[colName] = sumCustomItemsByLabel(reconciled.customAllowances, lbl);
      }
    });

    deductionLabels.forEach((lbl) => {
      const colName = `Deduction: ${lbl}`;
      if (!(colName in rowObj)) {
        rowObj[colName] = sumCustomItemsByLabel(reconciled.customDeductions, lbl);
      }
    });

    return rowObj;
  });

  const worksheet = XLSX.utils.json_to_sheet(exportData);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Salary');

  const safeTitle = monthTitle.replace(/[^a-zA-Z0-9_-]/g, '_');
  XLSX.writeFile(workbook, `Payroll_${safeTitle}.xlsx`);
}

/**
 * Exports current monthly payroll records to a CSV file.
 * Prepends UTF-8 BOM (\uFEFF) to guarantee Excel / external tools display Khmer Unicode & Chinese correctly.
 */
export function exportPayrollToCSV(monthTitle: string, records: PayrollRecord[]): void {
  const csvContent = generatePayrollCSVString(records);
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const safeTitle = monthTitle.replace(/[^a-zA-Z0-9_-]/g, '_');

  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `Payroll_${safeTitle}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
