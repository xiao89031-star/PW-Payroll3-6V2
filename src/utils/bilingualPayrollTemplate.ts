import * as XLSX from 'xlsx';
import {
  CustomSalaryItem,
  Employee,
  OvertimeRecord,
  ParsedSalaryRow,
  PayrollRecord,
  PayrollTaxSettings,
  PayrollTaxSnapshot,
} from '../types';
import {
  PAYROLL_KEYS,
  SalaryFieldsMap,
  calculateOvertimeLineTotal,
  calculatePayrollBreakdown,
  isValidHalfDayIncrement,
  parseNumericValue,
  resolveSalaryFieldValue,
  roundCurrency,
  validateAttendanceValues,
} from './payrollCalculator';
import {
  DEFAULT_PAYROLL_TAX_SETTINGS,
  DEFAULT_SALARY_TAX_LABEL,
  DEFAULT_SOCIAL_SECURITY_LABEL,
  applyDefaultTaxAndSocialSecurityToRecord,
  buildTaxSnapshotFromGlobal,
  calculateSalaryTax,
  calculateSocialSecurity,
  hasLegacySalaryTaxField,
  hasLegacySocialSecurityField,
  isSalaryTaxDeductionItem,
  isSocialSecurityDeductionItem,
  normalizePayrollTaxSettings,
} from './payrollTaxEngine';
import { getTelegramBindingStatus } from './excelParser';

export type BilingualTemplateLanguage = 'cn' | 'en';

export interface BilingualColumnDef {
  index: number;
  col: string;
  key: string;
  headerCn: string;
  headerEn: string;
  kind: 'text' | 'number' | 'calculated';
  width: number;
}

/**
 * Exact 34-column schema (Cols A–AH) matching the user's approved templates:
 * - PrimeWay_CMS_Payroll_Template_CN.csv / .xlsx
 * - PrimeWay_CMS_Payroll_Template_EN.csv / .xlsx
 *
 * Do NOT add, remove, rename, or reorder columns.
 */
export const BILINGUAL_TEMPLATE_COLUMNS: readonly BilingualColumnDef[] = [
  { index: 0, col: 'A', key: 'employeeId', headerCn: '员工编号', headerEn: 'Employee ID', kind: 'text', width: 16 },
  { index: 1, col: 'B', key: 'employeeName', headerCn: '员工姓名', headerEn: 'Employee Name', kind: 'text', width: 22 },
  { index: 2, col: 'C', key: 'position', headerCn: '职位', headerEn: 'Position', kind: 'text', width: 20 },
  { index: 3, col: 'D', key: 'telegramChatId', headerCn: 'Telegram ID（Chat ID）', headerEn: 'Telegram ID (Chat ID)', kind: 'text', width: 24 },
  { index: 4, col: 'E', key: 'payrollMonth', headerCn: '工资月份（YYYY-MM）', headerEn: 'Payroll Month (YYYY-MM)', kind: 'text', width: 22 },
  { index: 5, col: 'F', key: 'basicSalary', headerCn: '基本工资（美元）', headerEn: 'Basic Salary (USD)', kind: 'number', width: 18 },
  { index: 6, col: 'G', key: 'dailyWage', headerCn: '日工资（美元）', headerEn: 'Daily Wage (USD)', kind: 'calculated', width: 16 },
  { index: 7, col: 'H', key: 'expectedAttendance', headerCn: '应出勤天数', headerEn: 'Expected Attendance (Days)', kind: 'number', width: 22 },
  { index: 8, col: 'I', key: 'actualAttendance', headerCn: '实际出勤天数', headerEn: 'Actual Attendance (Days)', kind: 'number', width: 22 },
  { index: 9, col: 'J', key: 'unpaidLeaveDays', headerCn: '请假扣薪天数', headerEn: 'Unpaid Leave Days', kind: 'calculated', width: 18 },
  { index: 10, col: 'K', key: 'earnedBasicSalary', headerCn: '实际赚取基本工资（美元）', headerEn: 'Earned Basic Salary (USD)', kind: 'calculated', width: 24 },
  { index: 11, col: 'L', key: 'overtimeDays', headerCn: '天加班天数', headerEn: 'Overtime Days', kind: 'number', width: 16 },
  { index: 12, col: 'M', key: 'overtimeDailyRate', headerCn: '天加班单价（美元）', headerEn: 'Overtime Daily Rate (USD)', kind: 'number', width: 22 },
  { index: 13, col: 'N', key: 'overtimeHours', headerCn: '小时加班时长', headerEn: 'Overtime Hours', kind: 'number', width: 16 },
  { index: 14, col: 'O', key: 'overtimeHourlyRate', headerCn: '小时加班单价（美元）', headerEn: 'Overtime Hourly Rate (USD)', kind: 'number', width: 24 },
  { index: 15, col: 'P', key: 'totalOvertime', headerCn: '加班总额（美元）', headerEn: 'Total Overtime (USD)', kind: 'calculated', width: 20 },
  { index: 16, col: 'Q', key: 'holidaySalary', headerCn: '节假日薪资（美元）', headerEn: 'Holiday Salary (USD)', kind: 'number', width: 20 },
  { index: 17, col: 'R', key: 'performanceBonus', headerCn: '业绩奖励（美元）', headerEn: 'Performance Bonus (USD)', kind: 'number', width: 22 },
  { index: 18, col: 'S', key: 'otherAllowances', headerCn: '其他补贴（美元）', headerEn: 'Other Allowances (USD)', kind: 'number', width: 22 },
  { index: 19, col: 'T', key: 'totalAllowances', headerCn: '补贴合计（美元）', headerEn: 'Total Allowances (USD)', kind: 'calculated', width: 22 },
  { index: 20, col: 'U', key: 'cashAdvanceDeduction', headerCn: '备用金扣款（美元）', headerEn: 'Cash Advance Deduction (USD)', kind: 'number', width: 24 },
  { index: 21, col: 'V', key: 'equipmentDeduction', headerCn: '装备扣款（美元）', headerEn: 'Equipment Deduction (USD)', kind: 'number', width: 22 },
  { index: 22, col: 'W', key: 'attendanceDeduction', headerCn: '考勤扣款（美元）', headerEn: 'Attendance Deduction (USD)', kind: 'number', width: 24 },
  { index: 23, col: 'X', key: 'businessDeduction', headerCn: '业务扣款（美元）', headerEn: 'Business Deduction (USD)', kind: 'number', width: 22 },
  { index: 24, col: 'Y', key: 'socialSecurity', headerCn: '社保扣款（美元）', headerEn: 'Social Security (USD)', kind: 'number', width: 20 },
  { index: 25, col: 'Z', key: 'otherDeductions', headerCn: '其他扣款（美元）', headerEn: 'Other Deductions (USD)', kind: 'number', width: 22 },
  { index: 26, col: 'AA', key: 'salaryTax', headerCn: '工资税（美元）— CMS 自动计算', headerEn: 'Salary Tax (USD) - CMS Calculated', kind: 'number', width: 30 },
  { index: 27, col: 'AB', key: 'totalDeductions', headerCn: '扣款合计（美元）', headerEn: 'Total Deductions (USD)', kind: 'calculated', width: 22 },
  { index: 28, col: 'AC', key: 'totalIncome', headerCn: '总收入（美元）', headerEn: 'Total Income (USD)', kind: 'calculated', width: 20 },
  { index: 29, col: 'AD', key: 'netSalary', headerCn: '实发工资（美元）', headerEn: 'Net Salary (USD)', kind: 'calculated', width: 20 },
  { index: 30, col: 'AE', key: 'leaveRules', headerCn: '请假规则（天）', headerEn: 'Leave Rules (Days)', kind: 'text', width: 18 },
  { index: 31, col: 'AF', key: 'spouseAllowanceInfo', headerCn: '配偶补贴信息', headerEn: 'Spouse Allowance Info', kind: 'text', width: 20 },
  { index: 32, col: 'AG', key: 'childrenAllowanceInfo', headerCn: '子女补贴信息', headerEn: 'Children Allowance Info', kind: 'text', width: 20 },
  { index: 33, col: 'AH', key: 'importNotes', headerCn: '导入备注', headerEn: 'Import Notes', kind: 'text', width: 26 },
] as const;

export const EXCHANGE_RATE_COLUMN_DEF: BilingualColumnDef = {
  index: 34,
  col: 'AI',
  key: 'exchangeRateKhr',
  headerCn: '汇率（KHR）',
  headerEn: 'Exchange Rate (KHR)',
  kind: 'number',
  width: 22,
};

export const PROFESSIONAL_TEMPLATE_COLUMNS: readonly BilingualColumnDef[] = [
  ...BILINGUAL_TEMPLATE_COLUMNS,
  EXCHANGE_RATE_COLUMN_DEF,
] as const;

export const IMPORT_NOTES_KEY = '导入备注';

export const BILINGUAL_HEADERS_CN: string[] = BILINGUAL_TEMPLATE_COLUMNS.map((c) => c.headerCn);
export const BILINGUAL_HEADERS_EN: string[] = BILINGUAL_TEMPLATE_COLUMNS.map((c) => c.headerEn);

export const PROFESSIONAL_HEADERS_CN: string[] = PROFESSIONAL_TEMPLATE_COLUMNS.map((c) => c.headerCn);
export const PROFESSIONAL_HEADERS_EN: string[] = PROFESSIONAL_TEMPLATE_COLUMNS.map((c) => c.headerEn);

const TEXT_COLUMN_INDICES = new Set<number>([0, 1, 2, 3, 4, 30, 31, 32, 33]);
const INPUT_COLUMN_INDICES = [
  0, 1, 2, 3, 4, 5, 7, 8, 11, 12, 13, 14, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 30, 31, 32, 33, 34,
];

function normalizeHeaderCell(cell: unknown): string {
  if (cell === undefined || cell === null) return '';
  return String(cell)
    .replace(/^\uFEFF/, '')
    .replace(/[ \t]*\r?\n[ \t]*（/g, '（')
    .replace(/[ \t]*\r?\n[ \t]*/g, ' ')
    .trim();
}

export interface BilingualDetectionResult {
  isBilingualTemplate: boolean;
  detectedLanguage: BilingualTemplateLanguage | null;
  headerRowIndex: number;
  structureErrors: string[];
  exactMatch: boolean;
}

/**
 * Inspects sheet rows to determine whether the file uses the approved 34-column
 * Chinese or English Prime Way Payroll Template.
 */
export function detectBilingualPayrollTemplate(rows: unknown[][]): BilingualDetectionResult {
  if (!rows || rows.length === 0) {
    return {
      isBilingualTemplate: false,
      detectedLanguage: null,
      headerRowIndex: 0,
      structureErrors: [],
      exactMatch: false,
    };
  }

  let bestRowIdx = 0;
  let bestLang: BilingualTemplateLanguage | null = null;
  let bestScore = 0;

  const scanLimit = Math.min(rows.length, 25);
  const cnSet = new Set(PROFESSIONAL_HEADERS_CN);
  const enSet = new Set(PROFESSIONAL_HEADERS_EN);
  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length === 0) continue;

    const normalized = row.map(normalizeHeaderCell);

    let cnMatches = 0;
    let enMatches = 0;
    for (const h of normalized) {
      if (!h) continue;
      if (cnSet.has(h)) cnMatches++;
      if (enSet.has(h)) enMatches++;
    }

    if (cnMatches > bestScore) {
      bestScore = cnMatches;
      bestLang = 'cn';
      bestRowIdx = r;
    }
    if (enMatches > bestScore) {
      bestScore = enMatches;
      bestLang = 'en';
      bestRowIdx = r;
    }
  }

  // Require at least 10 matching bilingual template headers to classify as a bilingual template
  // (avoids false positives on legacy B–AE files).
  if (!bestLang || bestScore < 10) {
    return {
      isBilingualTemplate: false,
      detectedLanguage: null,
      headerRowIndex: 0,
      structureErrors: [],
      exactMatch: false,
    };
  }

  const baseHeaders = bestLang === 'cn' ? BILINGUAL_HEADERS_CN : BILINGUAL_HEADERS_EN;
  const extendedHeaders = bestLang === 'cn' ? PROFESSIONAL_HEADERS_CN : PROFESSIONAL_HEADERS_EN;
  const actualRow = (rows[bestRowIdx] || []).map(normalizeHeaderCell);
  const structureErrors: string[] = [];

  // Trim trailing blank header cells only when checking for extra unexpected columns
  let effectiveActualLen = actualRow.length;
  while (effectiveActualLen > 0 && actualRow[effectiveActualLen - 1] === '') {
    effectiveActualLen--;
  }

  const useExtendedSchema = effectiveActualLen === extendedHeaders.length;
  const expectedHeaders = useExtendedSchema ? extendedHeaders : baseHeaders;
  const expectedColDefs = useExtendedSchema
    ? PROFESSIONAL_TEMPLATE_COLUMNS
    : BILINGUAL_TEMPLATE_COLUMNS;

  if (
    effectiveActualLen !== baseHeaders.length &&
    effectiveActualLen !== extendedHeaders.length
  ) {
    structureErrors.push(
      `Invalid column count: expected ${baseHeaders.length} columns (A–AH) or ${extendedHeaders.length} columns (A–AI), found ${effectiveActualLen}. Please use the approved ${bestLang === 'cn' ? 'Chinese' : 'English'} payroll template without adding or removing columns.`
    );
  }

  const mismatchedCols: string[] = [];
  for (let i = 0; i < expectedHeaders.length; i++) {
    const expected = expectedHeaders[i];
    const actual = actualRow[i] || '';
    if (actual !== expected) {
      const colLetter = expectedColDefs[i].col;
      mismatchedCols.push(
        actual
          ? `Col ${colLetter}: expected "${expected}", found "${actual}"`
          : `Col ${colLetter}: missing required header "${expected}"`
      );
    }
  }

  if (mismatchedCols.length > 0) {
    const preview = mismatchedCols.slice(0, 5).join('; ');
    const more = mismatchedCols.length > 5 ? ` (+${mismatchedCols.length - 5} more)` : '';
    structureErrors.push(`Template header mismatch — ${preview}${more}.`);
  }

  return {
    isBilingualTemplate: true,
    detectedLanguage: bestLang,
    headerRowIndex: bestRowIdx,
    structureErrors,
    exactMatch: structureErrors.length === 0,
  };
}

/**
 * Extracts a 2D array from an XLSX worksheet while preserving exact text values
 * (especially long numeric Telegram IDs and Employee IDs without scientific notation)
 * and full numeric precision for salary/attendance cells.
 */
export function extractSheetRowsPreservingText(sheet: XLSX.WorkSheet): unknown[][] {
  const ref = sheet['!ref'];
  if (!ref) return [];

  const range = XLSX.utils.decode_range(ref);
  const rows: unknown[][] = [];

  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: unknown[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[addr];
      if (!cell || cell.t === 'z') {
        row.push('');
        continue;
      }

      if (cell.t === 's') {
        row.push(typeof cell.v === 'string' ? cell.v : String(cell.v ?? ''));
      } else if (cell.t === 'n') {
        const colOffset = c - range.s.c;
        if (r > range.s.r && TEXT_COLUMN_INDICES.has(colOffset)) {
          // Preserve integer IDs without scientific notation
          if (typeof cell.v === 'number' && Number.isFinite(cell.v)) {
            if (Number.isInteger(cell.v)) {
              row.push(cell.v.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 0 }));
            } else if (typeof cell.w === 'string' && !/[eE]/.test(cell.w)) {
              row.push(cell.w.trim());
            } else {
              row.push(String(cell.v));
            }
          } else {
            row.push(cell.w ?? '');
          }
        } else {
          row.push(cell.v);
        }
      } else if (cell.t === 'b') {
        row.push(String(cell.v));
      } else if (cell.v !== undefined && cell.v !== null) {
        row.push(cell.v);
      } else {
        row.push('');
      }
    }
    rows.push(row);
  }

  return rows;
}

/**
 * Inspects all worksheets in an uploaded Excel workbook (supporting 2-sheet
 * "English Template" + "中文模板" workbooks as well as single-sheet files)
 * and extracts rows from the first bilingual payroll sheet that contains actual
 * employee data rows. If all bilingual sheets are blank, returns the first
 * bilingual sheet; otherwise falls back to the first worksheet for legacy imports.
 */
export function extractBestPayrollSheetFromWorkbook(workbook: XLSX.WorkBook): {
  sheetName: string | null;
  rows: unknown[][];
} {
  const sheetNames = workbook.SheetNames || [];
  if (sheetNames.length === 0) {
    return { sheetName: null, rows: [] };
  }

  let firstBilingualFallback: { sheetName: string; rows: unknown[][] } | null = null;
  let firstSheetRows: unknown[][] | null = null;

  for (const name of sheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const rows = extractSheetRowsPreservingText(sheet);
    if (firstSheetRows === null) {
      firstSheetRows = rows;
    }

    const detection = detectBilingualPayrollTemplate(rows);
    if (!detection.isBilingualTemplate) continue;

    if (!firstBilingualFallback) {
      firstBilingualFallback = { sheetName: name, rows };
    }

    // Count non-empty data rows below the detected table header
    let dataRowCount = 0;
    for (let r = detection.headerRowIndex + 1; r < rows.length; r++) {
      const row = rows[r];
      if (!Array.isArray(row)) continue;
      const hasInput = INPUT_COLUMN_INDICES.some((idx) => {
        const val = row[idx];
        return val !== undefined && val !== null && String(val).trim() !== '';
      });
      if (hasInput) {
        dataRowCount++;
        break;
      }
    }

    if (dataRowCount > 0) {
      return { sheetName: name, rows };
    }
  }

  if (firstBilingualFallback) {
    return firstBilingualFallback;
  }

  return {
    sheetName: sheetNames[0],
    rows: firstSheetRows || [],
  };
}

function getTemplateFormulasForRow(excelRowNum: number, guarded: boolean): Record<number, string> {
  const r = excelRowNum;
  const wrap = (expr: string) => (guarded ? `IF(A${r}="","",${expr})` : expr);
  return {
    6: wrap(`IF(H${r}>0,F${r}/H${r},0)`), // G: Daily Wage
    9: wrap(`IF(H${r}>0,MAX(0,H${r}-I${r}),0)`), // J: Unpaid Leave Days
    10: wrap(`IF(H${r}>0,ROUND((F${r}/H${r})*I${r},2),F${r})`), // K: Earned Basic Salary
    15: wrap(`ROUND((L${r}*M${r})+(N${r}*O${r}),2)`), // P: Total Overtime
    19: wrap(`ROUND(SUM(Q${r}:S${r}),2)`), // T: Total Allowances
    27: wrap(`ROUND(SUM(U${r}:AA${r}),2)`), // AB: Total Deductions
    28: wrap(`ROUND(K${r}+P${r}+T${r},2)`), // AC: Total Income
    29: wrap(`ROUND(AC${r}-AB${r},2)`), // AD: Net Salary
  };
}

/**
 * Builds an approved blank bilingual Excel template workbook (.xlsx)
 * with exact 34 columns (A–AH), text formatting on ID columns, and ready-to-use Excel formulas.
 */
export function buildBilingualTemplateWorkbook(
  lang: BilingualTemplateLanguage,
  options?: { prefillFormulaRows?: number }
): XLSX.WorkBook {
  const headers = lang === 'cn' ? BILINGUAL_HEADERS_CN : BILINGUAL_HEADERS_EN;
  const formulaRowCount = options?.prefillFormulaRows ?? 50;

  const ws: XLSX.WorkSheet = {};

  // Row 1: exact 34 approved headers
  for (let c = 0; c < headers.length; c++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c });
    ws[addr] = { t: 's', v: headers[c] };
  }

  // Rows 2..(formulaRowCount + 1): guarded formulas + text cell formatting for Employee ID, Telegram ID, Payroll Month
  for (let r = 1; r <= formulaRowCount; r++) {
    const excelRow = r + 1;
    const formulas = getTemplateFormulasForRow(excelRow, true);

    for (const textCol of [0, 3, 4]) {
      const addr = XLSX.utils.encode_cell({ r, c: textCol });
      ws[addr] = { t: 's', v: '', z: '@' };
    }

    for (const [colIdxStr, formula] of Object.entries(formulas)) {
      const colIdx = Number(colIdxStr);
      const addr = XLSX.utils.encode_cell({ r, c: colIdx });
      ws[addr] = {
        t: 's',
        v: '',
        f: formula,
        z: colIdx === 9 ? '0.##' : '0.00',
      };
    }
  }

  ws['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: formulaRowCount, c: headers.length - 1 },
  });
  ws['!cols'] = BILINGUAL_TEMPLATE_COLUMNS.map((c) => ({ wch: c.width }));

  const wb = XLSX.utils.book_new();
  const sheetName = lang === 'cn' ? 'Payroll_CN' : 'Payroll_EN';
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return wb;
}

export function getBilingualTemplateFilename(lang: BilingualTemplateLanguage): string {
  return lang === 'cn'
    ? 'PrimeWay_CMS_Payroll_Template_CN.xlsx'
    : 'PrimeWay_CMS_Payroll_Template_EN.xlsx';
}

export function downloadBilingualTemplate(lang: BilingualTemplateLanguage): void {
  const wb = buildBilingualTemplateWorkbook(lang);
  XLSX.writeFile(wb, getBilingualTemplateFilename(lang));
}

function resolveExportOvertimeSplit(rec: PayrollRecord, reconciled: ReturnType<typeof calculatePayrollBreakdown>): {
  otDays: number | null;
  otDailyRate: number | null;
  otHours: number | null;
  otHourlyRate: number | null;
} {
  const records = reconciled.overtimeRecords || [];
  if (records.length > 0) {
    let dayQty = 0;
    let dayTotal = 0;
    let hourQty = 0;
    let hourTotal = 0;

    for (const item of records) {
      if (item.unit === 'day') {
        dayQty += item.quantity;
        dayTotal += item.total;
      } else if (item.unit === 'hour') {
        hourQty += item.quantity;
        hourTotal += item.total;
      }
    }

    const cleanDayQty = Math.round(dayQty * 10000) / 10000;
    const cleanHourQty = Math.round(hourQty * 10000) / 10000;

    return {
      otDays: cleanDayQty > 0 ? cleanDayQty : null,
      otDailyRate: cleanDayQty > 0 ? Math.round((dayTotal / cleanDayQty) * 10000) / 10000 : null,
      otHours: cleanHourQty > 0 ? cleanHourQty : null,
      otHourlyRate: cleanHourQty > 0 ? Math.round((hourTotal / cleanHourQty) * 10000) / 10000 : null,
    };
  }

  // Fallback to legacy salaryFields overtime values
  const legacyDays = reconciled.overtimeDays;
  const legacyPay = reconciled.overtimePay;
  if (legacyPay !== null && legacyPay > 0) {
    if (legacyDays !== null && legacyDays > 0) {
      return {
        otDays: legacyDays,
        otDailyRate: Math.round((legacyPay / legacyDays) * 10000) / 10000,
        otHours: null,
        otHourlyRate: null,
      };
    }
    return {
      otDays: 1,
      otDailyRate: roundCurrency(legacyPay),
      otHours: null,
      otHourlyRate: null,
    };
  }

  return {
    otDays: legacyDays !== null && legacyDays > 0 ? legacyDays : null,
    otDailyRate: legacyDays !== null && legacyDays > 0 ? 0 : null,
    otHours: null,
    otHourlyRate: null,
  };
}

/**
 * Builds a bilingual Excel workbook (.xlsx) exporting payroll records for a given month
 * using the exact 34-column approved template structure (Cols A–AH).
 *
 * Guarantees:
 * - Exact column headers & order matching approved CN/EN templates
 * - Telegram ID exported strictly as text ('@') to prevent truncation / scientific notation
 * - Calculated columns include both exact Excel formulas and cached numeric values
 * - System-managed fields (messageStatus, confirmationStatus) are NOT exported into template columns
 */
export function buildBilingualExportWorkbook(
  lang: BilingualTemplateLanguage,
  monthId: string,
  records: PayrollRecord[],
  employees?: Employee[]
): XLSX.WorkBook {
  const headers = lang === 'cn' ? BILINGUAL_HEADERS_CN : BILINGUAL_HEADERS_EN;
  const empById = new Map<string, Employee>();
  (employees || []).forEach((e) => {
    if (e.employeeId) empById.set(e.employeeId.trim().toUpperCase(), e);
  });

  const ws: XLSX.WorkSheet = {};

  for (let c = 0; c < headers.length; c++) {
    const addr = XLSX.utils.encode_cell({ r: 0, c });
    ws[addr] = { t: 's', v: headers[c] };
  }

  records.forEach((rec, idx) => {
    const r = idx + 1;
    const excelRow = r + 1;
    const emp = empById.get((rec.employeeId || '').trim().toUpperCase());

    const reconciled = calculatePayrollBreakdown(rec.salaryFields || {}, {
      employee: emp,
      customAllowances: rec.customAllowances,
      customDeductions: rec.customDeductions,
      overtimeRecords: rec.overtimeRecords,
      fallbackNetSalary: rec.netSalary,
      forceCalculateTotals: true,
    });

    const formulas = getTemplateFormulasForRow(excelRow, false);
    const otSplit = resolveExportOvertimeSplit(rec, reconciled);

    // Sum custom allowances into Other Allowances (Col S) for lossless round-trip
    const otherAllowancesVal =
      reconciled.otherAllowances !== null || reconciled.customAllowancesTotal > 0
        ? roundCurrency((reconciled.otherAllowances ?? 0) + reconciled.customAllowancesTotal)
        : null;

    // Separate Social Security (Col Y), Salary Tax (Col AA), and Other Deductions (Col Z)
    let socialSecurityCustom = 0;
    let hasSocialSecurityCustom = false;
    let salaryTaxCustom = 0;
    let hasSalaryTaxCustom = false;
    let otherCustomDeductions = 0;
    let hasOtherCustomDeductions = false;

    for (const item of reconciled.customDeductions) {
      if (isSocialSecurityDeductionItem(item)) {
        socialSecurityCustom += item.amount;
        hasSocialSecurityCustom = true;
      } else if (isSalaryTaxDeductionItem(item)) {
        salaryTaxCustom += item.amount;
        hasSalaryTaxCustom = true;
      } else {
        otherCustomDeductions += item.amount;
        hasOtherCustomDeductions = true;
      }
    }

    const legacySocialSecurity = reconciled.socialSecurityDeduction;
    const exportSocialSecurity: number | null =
      hasSocialSecurityCustom || legacySocialSecurity !== null
        ? roundCurrency(socialSecurityCustom + (legacySocialSecurity ?? 0))
        : rec.taxSnapshot?.socialSecurityRemoved
        ? 0
        : null;

    const legacySalaryTax = reconciled.salaryTax;
    const exportSalaryTax: number | null =
      hasSalaryTaxCustom || legacySalaryTax !== null
        ? roundCurrency(salaryTaxCustom + (legacySalaryTax ?? 0))
        : rec.taxSnapshot?.taxRemoved
        ? 0
        : null;

    const legacyAdvance = reconciled.advanceSalary;
    const exportOtherDeductions: number | null =
      hasOtherCustomDeductions || (legacyAdvance !== null && legacyAdvance > 0)
        ? roundCurrency(otherCustomDeductions + (legacyAdvance ?? 0))
        : legacyAdvance === 0
        ? 0
        : null;

    const setTextCell = (c: number, value: string) => {
      const addr = XLSX.utils.encode_cell({ r, c });
      ws[addr] = { t: 's', v: value, z: '@' };
    };

    const setNumCell = (c: number, value: number | null, numFmt = '0.00') => {
      if (value === null || value === undefined || !Number.isFinite(value)) return;
      const addr = XLSX.utils.encode_cell({ r, c });
      ws[addr] = { t: 'n', v: value, z: numFmt };
    };

    const setFormulaCell = (c: number, value: number | null, formula: string, numFmt = '0.00') => {
      const addr = XLSX.utils.encode_cell({ r, c });
      ws[addr] = {
        t: 'n',
        v: value !== null && Number.isFinite(value) ? value : 0,
        f: formula,
        z: numFmt,
      };
    };

    const effectiveTelegramId = String(rec.telegramChatId || emp?.telegramChatId || '').trim();
    const effectiveName = rec.employeeName || emp?.employeeName || '';
    const effectivePosition = rec.position || rec.department || emp?.position || emp?.department || '';
    const effectiveMonth = rec.payrollMonth || monthId;

    // A–E: Employee & Month Info
    setTextCell(0, rec.employeeId || '');
    setTextCell(1, effectiveName);
    setTextCell(2, effectivePosition);
    setTextCell(3, effectiveTelegramId);
    setTextCell(4, effectiveMonth);

    // F–K: Basic Salary & Attendance
    const basicSalaryVal = reconciled.basicSalary ?? (reconciled.hasBreakdownInputs ? 0 : rec.netSalary);
    setNumCell(5, basicSalaryVal, '0.00');
    setFormulaCell(6, reconciled.dailyWage ?? 0, formulas[6], '0.00');
    setNumCell(7, reconciled.expectedAttendance, '0.##');
    setNumCell(8, reconciled.actualAttendance, '0.##');
    setFormulaCell(9, reconciled.unpaidDays ?? 0, formulas[9], '0.##');
    setFormulaCell(10, reconciled.earnedBasicSalary ?? basicSalaryVal ?? 0, formulas[10], '0.00');

    // L–P: Overtime
    setNumCell(11, otSplit.otDays, '0.####');
    setNumCell(12, otSplit.otDailyRate, '0.00##');
    setNumCell(13, otSplit.otHours, '0.####');
    setNumCell(14, otSplit.otHourlyRate, '0.00##');
    setFormulaCell(15, reconciled.totalOvertime, formulas[15], '0.00');

    // Q–T: Allowances
    setNumCell(16, reconciled.holidayPay, '0.00');
    setNumCell(17, reconciled.performanceBonus, '0.00');
    setNumCell(18, otherAllowancesVal, '0.00');
    setFormulaCell(19, reconciled.totalAllowances, formulas[19], '0.00');

    // U–AB: Deductions
    setNumCell(20, reconciled.reserveFundDeduction, '0.00');
    setNumCell(21, reconciled.equipmentDeduction, '0.00');
    setNumCell(22, reconciled.attendanceDeduction, '0.00');
    setNumCell(23, reconciled.businessDeduction, '0.00');
    setNumCell(24, exportSocialSecurity, '0.00');
    setNumCell(25, exportOtherDeductions, '0.00');
    setNumCell(26, exportSalaryTax, '0.00');
    setFormulaCell(27, reconciled.totalDeductions, formulas[27], '0.00');

    // AC–AD: Summary
    setFormulaCell(28, reconciled.totalIncome, formulas[28], '0.00');
    const resolvedNet =
      reconciled.hasBreakdownInputs && !reconciled.calculationBlocked
        ? reconciled.netSalary
        : rec.netSalary;
    setFormulaCell(29, resolvedNet, formulas[29], '0.00');

    // AE–AH: Reference / Notes
    const leaveRules = resolveSalaryFieldValue(rec.salaryFields, PAYROLL_KEYS.LEAVE_RULES);
    const spouseInfo = resolveSalaryFieldValue(rec.salaryFields, PAYROLL_KEYS.SPOUSE_INFO);
    const childrenInfo = resolveSalaryFieldValue(rec.salaryFields, PAYROLL_KEYS.CHILDREN_INFO);
    const importNotes = rec.salaryFields?.[IMPORT_NOTES_KEY];

    setTextCell(30, leaveRules !== undefined && leaveRules !== null ? String(leaveRules) : '');
    setTextCell(31, spouseInfo !== undefined && spouseInfo !== null ? String(spouseInfo) : '');
    setTextCell(32, childrenInfo !== undefined && childrenInfo !== null ? String(childrenInfo) : '');
    setTextCell(33, importNotes !== undefined && importNotes !== null ? String(importNotes) : '');
  });

  ws['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(records.length, 0), c: headers.length - 1 },
  });
  ws['!cols'] = BILINGUAL_TEMPLATE_COLUMNS.map((c) => ({ wch: c.width }));

  const wb = XLSX.utils.book_new();
  const sheetName = lang === 'cn' ? 'Payroll_CN' : 'Payroll_EN';
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return wb;
}

export function getBilingualExportFilename(lang: BilingualTemplateLanguage, monthId: string): string {
  const safeMonth = (monthId || 'export').replace(/[^a-zA-Z0-9_-]/g, '_');
  return lang === 'cn'
    ? `PrimeWay_Payroll_${safeMonth}_CN.xlsx`
    : `PrimeWay_Payroll_${safeMonth}_EN.xlsx`;
}

export function exportBilingualPayrollToExcel(
  lang: BilingualTemplateLanguage,
  monthId: string,
  records: PayrollRecord[],
  employees?: Employee[]
): void {
  const wb = buildBilingualExportWorkbook(lang, monthId, records, employees);
  XLSX.writeFile(wb, getBilingualExportFilename(lang, monthId));
}

function isBlankCell(val: unknown): boolean {
  return val === undefined || val === null || String(val).trim() === '';
}

function parseStrictNonNegativeNumber(
  raw: unknown,
  fieldLabel: string,
  errors: string[],
  options?: { precision?: number }
): number | null {
  if (isBlankCell(raw)) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      errors.push(`Invalid numeric value in "${fieldLabel}"`);
      return null;
    }
    if (raw < 0) {
      errors.push(`"${fieldLabel}" cannot be negative (${raw})`);
      return null;
    }
    const factor = options?.precision ? Math.pow(10, options.precision) : 100;
    return Math.round((raw + Number.EPSILON) * factor) / factor;
  }

  const str = String(raw).trim();
  const clean = str.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(clean)) {
    errors.push(`Invalid numeric value "${str}" in "${fieldLabel}"`);
    return null;
  }
  const num = Number(clean);
  if (!Number.isFinite(num)) {
    errors.push(`Invalid numeric value "${str}" in "${fieldLabel}"`);
    return null;
  }
  if (num < 0) {
    errors.push(`"${fieldLabel}" cannot be negative (${num})`);
    return null;
  }
  const factor = options?.precision ? Math.pow(10, options.precision) : 100;
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

function parseRawTextCell(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (Number.isInteger(val)) {
      return val.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 0 });
    }
    return String(val);
  }
  return String(val).trim();
}

export interface BilingualImportPreviewResult {
  isBilingualTemplate: boolean;
  detectedLanguage: BilingualTemplateLanguage | null;
  headerRowIndex: number;
  payrollMonth: string;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  matchedEmployeesCount: number;
  lockedProtectedCount: number;
  telegramConflictCount: number;
  totalIncome: number;
  totalDeductions: number;
  estimatedNetSalary: number;
  fileErrors: string[];
  rows: ParsedSalaryRow[];
  hasErrors: boolean;
}

/**
 * Parses and validates a 2D sheet array from the approved Chinese or English
 * 34-column Prime Way Payroll Template, applying CMS calculation rules and
 * global Payroll Tax & Social Security settings identically for both languages.
 */
export function parseAndValidateBilingualPayrollSheet(
  rows: unknown[][],
  options: {
    selectedMonthId: string;
    employees: Employee[];
    existingRecords?: PayrollRecord[];
    payrollTaxSettings?: PayrollTaxSettings;
    nowIso?: string;
  }
): BilingualImportPreviewResult {
  const { selectedMonthId, employees, existingRecords = [] } = options;
  const nowIso = options.nowIso || new Date().toISOString();
  const taxSettings = normalizePayrollTaxSettings(
    options.payrollTaxSettings || DEFAULT_PAYROLL_TAX_SETTINGS
  );

  const detection = detectBilingualPayrollTemplate(rows);
  if (!detection.isBilingualTemplate || !detection.detectedLanguage) {
    return {
      isBilingualTemplate: false,
      detectedLanguage: null,
      headerRowIndex: 0,
      payrollMonth: selectedMonthId,
      totalRows: 0,
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      matchedEmployeesCount: 0,
      lockedProtectedCount: 0,
      telegramConflictCount: 0,
      totalIncome: 0,
      totalDeductions: 0,
      estimatedNetSalary: 0,
      fileErrors: [],
      rows: [],
      hasErrors: false,
    };
  }

  const lang = detection.detectedLanguage;
  const fileErrors = [...detection.structureErrors];

  if (fileErrors.length > 0) {
    return {
      isBilingualTemplate: true,
      detectedLanguage: lang,
      headerRowIndex: detection.headerRowIndex,
      payrollMonth: selectedMonthId,
      totalRows: 0,
      validCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      matchedEmployeesCount: 0,
      lockedProtectedCount: 0,
      telegramConflictCount: 0,
      totalIncome: 0,
      totalDeductions: 0,
      estimatedNetSalary: 0,
      fileErrors,
      rows: [],
      hasErrors: true,
    };
  }

  const empMap = new Map<string, Employee>();
  for (const emp of employees) {
    if (emp.employeeId) {
      empMap.set(emp.employeeId.trim().toUpperCase(), emp);
    }
  }

  const existingByKey = new Map<string, PayrollRecord>();
  for (const rec of existingRecords) {
    const key = (rec.payrollRecordId || `${rec.payrollMonth}_${rec.employeeId}`).toUpperCase();
    existingByKey.set(key, rec);
  }

  const seenEmployeeMonth = new Map<string, number>();
  const parsedRows: ParsedSalaryRow[] = [];
  let duplicateCount = 0;
  let matchedEmployeesCount = 0;
  let lockedProtectedCount = 0;
  let telegramConflictCount = 0;

  const colLabel = (idx: number) =>
    lang === 'cn' ? BILINGUAL_TEMPLATE_COLUMNS[idx].headerCn : BILINGUAL_TEMPLATE_COLUMNS[idx].headerEn;

  for (let r = detection.headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length === 0) continue;

    // Skip empty template rows (including rows that only carry blank guarded formulas)
    const hasAnyInput = INPUT_COLUMN_INDICES.some((idx) => !isBlankCell(row[idx]));
    if (!hasAnyInput) continue;

    const validationErrors: string[] = [];
    const excelRowNum = r + 1;

    const rawEmpId = parseRawTextCell(row[0]);
    const rawEmpName = parseRawTextCell(row[1]);
    const rawPosition = parseRawTextCell(row[2]);
    const uploadedTelegramId = parseRawTextCell(row[3]);
    const rawPayrollMonth = parseRawTextCell(row[4]);

    // 1. Validate Employee ID & match Employee Directory
    const matchedEmployee = rawEmpId ? empMap.get(rawEmpId.toUpperCase()) : undefined;
    if (!rawEmpId) {
      validationErrors.push('Missing Employee ID');
    } else if (!matchedEmployee) {
      validationErrors.push(`Employee ID "${rawEmpId}" not found in Employee Directory`);
    } else {
      matchedEmployeesCount++;
    }

    // 2. Validate Payroll Month (YYYY-MM) against selected month
    let effectiveMonth = selectedMonthId;
    if (rawPayrollMonth) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(rawPayrollMonth)) {
        validationErrors.push(
          `Invalid Payroll Month format "${rawPayrollMonth}" (expected YYYY-MM)`
        );
      } else if (selectedMonthId && rawPayrollMonth !== selectedMonthId) {
        validationErrors.push(
          `Payroll Month "${rawPayrollMonth}" does not match selected month "${selectedMonthId}"`
        );
      }
      effectiveMonth = rawPayrollMonth;
    }

    // 3. Duplicate Employee ID + Payroll Month check within uploaded file
    let isDuplicate = false;
    if (rawEmpId) {
      const dupKey = `${rawEmpId.toUpperCase()}__${effectiveMonth}`;
      const firstRow = seenEmployeeMonth.get(dupKey);
      if (firstRow !== undefined) {
        isDuplicate = true;
        duplicateCount++;
        validationErrors.push(
          `Duplicate Employee ID "${rawEmpId}" for ${effectiveMonth} (already appeared in row ${firstRow})`
        );
      } else {
        seenEmployeeMonth.set(dupKey, excelRowNum);
      }
    }

    // 4. Telegram ID validation & conflict warning (never auto-overwrites binding)
    let telegramConflictWarning: string | undefined;
    const existingChatId = (matchedEmployee?.telegramChatId || '').trim();
    if (uploadedTelegramId) {
      const uploadedStatus = getTelegramBindingStatus(uploadedTelegramId);
      if (uploadedStatus === 'invalid_chat_id') {
        telegramConflictWarning = `Uploaded Telegram ID "${uploadedTelegramId}" is not a valid private numeric Chat ID (5–15 digits). Existing binding will be preserved.`;
        telegramConflictCount++;
      } else if (existingChatId && uploadedTelegramId !== existingChatId) {
        telegramConflictWarning = `Telegram ID conflict: file has "${uploadedTelegramId}", CMS Employee Directory has "${existingChatId}". Existing binding will NOT be overwritten.`;
        telegramConflictCount++;
      } else if (!existingChatId) {
        telegramConflictWarning = `File has Telegram ID "${uploadedTelegramId}", but employee has no bound Chat ID in Employee Directory. Existing binding will NOT be overwritten automatically.`;
        telegramConflictCount++;
      }
    }

    // 5. Parse all numeric input fields
    const basicSalary = parseStrictNonNegativeNumber(row[5], colLabel(5), validationErrors);
    const expectedAttendance = parseStrictNonNegativeNumber(row[7], colLabel(7), validationErrors);
    const actualAttendance = parseStrictNonNegativeNumber(row[8], colLabel(8), validationErrors);
    const otDays = parseStrictNonNegativeNumber(row[11], colLabel(11), validationErrors, { precision: 4 });
    const otDailyRate = parseStrictNonNegativeNumber(row[12], colLabel(12), validationErrors, { precision: 4 });
    const otHours = parseStrictNonNegativeNumber(row[13], colLabel(13), validationErrors, { precision: 4 });
    const otHourlyRate = parseStrictNonNegativeNumber(row[14], colLabel(14), validationErrors, { precision: 4 });
    const holidaySalary = parseStrictNonNegativeNumber(row[16], colLabel(16), validationErrors);
    const performanceBonus = parseStrictNonNegativeNumber(row[17], colLabel(17), validationErrors);
    const otherAllowances = parseStrictNonNegativeNumber(row[18], colLabel(18), validationErrors);
    const cashAdvanceDeduction = parseStrictNonNegativeNumber(row[20], colLabel(20), validationErrors);
    const equipmentDeduction = parseStrictNonNegativeNumber(row[21], colLabel(21), validationErrors);
    const attendanceDeduction = parseStrictNonNegativeNumber(row[22], colLabel(22), validationErrors);
    const businessDeduction = parseStrictNonNegativeNumber(row[23], colLabel(23), validationErrors);
    const socialSecurityInput = parseStrictNonNegativeNumber(row[24], colLabel(24), validationErrors);
    const otherDeductionsInput = parseStrictNonNegativeNumber(row[25], colLabel(25), validationErrors);
    const salaryTaxInput = parseStrictNonNegativeNumber(row[26], colLabel(26), validationErrors);

    const leaveRules = parseRawTextCell(row[30]);
    const spouseInfo = parseRawTextCell(row[31]);
    const childrenInfo = parseRawTextCell(row[32]);
    const importNotes = parseRawTextCell(row[33]);
    const exchangeRateLabel = lang === 'cn' ? EXCHANGE_RATE_COLUMN_DEF.headerCn : EXCHANGE_RATE_COLUMN_DEF.headerEn;
    const exchangeRateInput = parseStrictNonNegativeNumber(row[34], exchangeRateLabel, validationErrors, {
      precision: 4,
    });
    if (exchangeRateInput !== null && exchangeRateInput <= 0) {
      validationErrors.push(`"${exchangeRateLabel}" must be greater than 0.`);
    }

    // 6. Validate Attendance Rules
    if (expectedAttendance === null && actualAttendance !== null) {
      validationErrors.push('Expected Attendance is required when Actual Attendance is entered.');
    } else if (expectedAttendance !== null || actualAttendance !== null) {
      if (expectedAttendance !== null && !isValidHalfDayIncrement(expectedAttendance)) {
        validationErrors.push(
          `Expected Attendance (${expectedAttendance}) must be in 0.5-day increments.`
        );
      }
      if (actualAttendance !== null && !isValidHalfDayIncrement(actualAttendance)) {
        validationErrors.push(
          `Actual Attendance (${actualAttendance}) must be in 0.5-day increments.`
        );
      }
      const attCheck = validateAttendanceValues(expectedAttendance, actualAttendance);
      if (!attCheck.valid && attCheck.error) {
        if (!validationErrors.includes(attCheck.error)) {
          validationErrors.push(attCheck.error);
        }
      }
    }

    // 7. Validate Overtime pairs & construct structured OvertimeRecord[]
    const overtimeRecords: OvertimeRecord[] = [];
    if (otDays !== null && otDays > 0) {
      if (otDailyRate === null) {
        validationErrors.push('Overtime Daily Rate (USD) is required when Overtime Days > 0.');
      } else {
        overtimeRecords.push({
          id: `ot_day_${excelRowNum}`,
          type: 'Overtime (Days)',
          unit: 'day',
          quantity: otDays,
          rate: otDailyRate,
          total: calculateOvertimeLineTotal(otDays, otDailyRate),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    }
    if (otHours !== null && otHours > 0) {
      if (otHourlyRate === null) {
        validationErrors.push('Overtime Hourly Rate (USD) is required when Overtime Hours > 0.');
      } else {
        overtimeRecords.push({
          id: `ot_hour_${excelRowNum}`,
          type: 'Overtime (Hours)',
          unit: 'hour',
          quantity: otHours,
          rate: otHourlyRate,
          total: calculateOvertimeLineTotal(otHours, otHourlyRate),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    }

    // 8. Build canonical salaryFields (identical regardless of CN or EN template)
    const canonicalFields: SalaryFieldsMap = {
      [PAYROLL_KEYS.NAME]: matchedEmployee?.employeeName || rawEmpName || '',
      [PAYROLL_KEYS.POSITION]:
        matchedEmployee?.position || matchedEmployee?.department || rawPosition || 'Staff',
      [PAYROLL_KEYS.BASIC_SALARY]: basicSalary,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: expectedAttendance,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: actualAttendance,
      [PAYROLL_KEYS.OVERTIME_DAYS]: otDays,
      [PAYROLL_KEYS.HOLIDAY_PAY]: holidaySalary,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: performanceBonus,
      [PAYROLL_KEYS.OTHER_ALLOWANCES]: otherAllowances,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: cashAdvanceDeduction,
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: equipmentDeduction,
      [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: attendanceDeduction,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: businessDeduction,
      // Social Security & Salary Tax are stored as managed customDeductions (zero duplication)
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: null,
      [PAYROLL_KEYS.ADVANCE_SALARY]: null,
      [PAYROLL_KEYS.SALARY_TAX]: null,
      [PAYROLL_KEYS.LEAVE_RULES]: leaveRules || null,
      [PAYROLL_KEYS.SPOUSE_INFO]: spouseInfo || null,
      [PAYROLL_KEYS.CHILDREN_INFO]: childrenInfo || null,
      'Employee ID': matchedEmployee?.employeeId || rawEmpId,
    };
    if (importNotes) {
      canonicalFields[IMPORT_NOTES_KEY] = importNotes;
    }

    // 9. Build custom deductions (Other Deductions, Social Security, Salary Tax)
    const customDeductions: CustomSalaryItem[] = [];
    if (otherDeductionsInput !== null && otherDeductionsInput > 0) {
      customDeductions.push({
        id: `deduct_other_${excelRowNum}`,
        label: 'Other Deductions',
        amount: otherDeductionsInput,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    // Pre-calculate income to determine CMS Salary Tax and Social Security defaults/overrides
    const preCalc = calculatePayrollBreakdown(canonicalFields, {
      employee: matchedEmployee,
      customAllowances: [],
      customDeductions,
      overtimeRecords,
      forceCalculateTotals: true,
    });

    const snapshot: PayrollTaxSnapshot = buildTaxSnapshotFromGlobal(taxSettings, nowIso);
    if (exchangeRateInput !== null && exchangeRateInput > 0) {
      snapshot.exchangeRateKhr = exchangeRateInput;
    }
    const totalIncomeUsd = preCalc.calculationBlocked ? 0 : preCalc.totalIncome;
    const autoTax = calculateSalaryTax(totalIncomeUsd, snapshot);
    const autoSs = calculateSocialSecurity(totalIncomeUsd, snapshot.socialSecurity);

    snapshot.appliedTaxRatePercent = snapshot.salaryTaxEnabled
      ? autoTax.applicableRatePercent
      : null;
    snapshot.taxableIncomeKhr = autoTax.taxableKhr;

    // Handle Social Security (Col Y):
    // - Blank -> CMS auto-applies global default (បសស) when enabled
    // - Explicit 0 -> mark socialSecurityRemoved = true (no auto-add)
    // - Explicit > 0 -> apply exact value (marking manual override only if different from default)
    let resolvedSocialSecurityAmount = 0;
    if (socialSecurityInput !== null) {
      if (socialSecurityInput === 0) {
        snapshot.socialSecurityRemoved = true;
        resolvedSocialSecurityAmount = 0;
      } else {
        const matchesAuto =
          snapshot.socialSecurity.enabled &&
          Math.abs(socialSecurityInput - autoSs.amountUsd) < 0.005;
        snapshot.socialSecurityOverridden = !matchesAuto;
        resolvedSocialSecurityAmount = socialSecurityInput;
        customDeductions.push({
          id: `deduct_nssf_${excelRowNum}`,
          label: snapshot.socialSecurity.label || DEFAULT_SOCIAL_SECURITY_LABEL,
          amount: socialSecurityInput,
          systemType: 'social_security',
          rateDisplay: matchesAuto ? autoSs.rateDisplay : 'Manual',
          isManualOverride: !matchesAuto,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    } else if (snapshot.socialSecurity.enabled) {
      resolvedSocialSecurityAmount = autoSs.amountUsd;
      customDeductions.push({
        id: `deduct_nssf_${excelRowNum}`,
        label: autoSs.label,
        amount: autoSs.amountUsd,
        systemType: 'social_security',
        rateDisplay: autoSs.rateDisplay,
        isManualOverride: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    // Handle Salary Tax (Col AA):
    // - Blank -> CMS auto-calculates using global Payroll Tax Settings
    // - Explicit value matching CMS auto-tax -> keep auto (isManualOverride: false)
    // - Explicit 0 when auto-tax > 0 -> mark taxRemoved = true
    // - Explicit custom amount -> preserve exact amount as manual override (zero double-calculation)
    let resolvedSalaryTaxAmount = 0;
    if (salaryTaxInput !== null) {
      const matchesAuto =
        snapshot.salaryTaxEnabled && Math.abs(salaryTaxInput - autoTax.taxUsd) < 0.005;
      if (matchesAuto) {
        resolvedSalaryTaxAmount = autoTax.taxUsd;
        customDeductions.push({
          id: `deduct_tax_${excelRowNum}`,
          label: DEFAULT_SALARY_TAX_LABEL,
          amount: autoTax.taxUsd,
          systemType: 'salary_tax',
          rateDisplay: autoTax.rateDisplay,
          isManualOverride: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      } else if (salaryTaxInput === 0) {
        snapshot.taxRemoved = true;
        resolvedSalaryTaxAmount = 0;
      } else {
        snapshot.taxOverridden = true;
        resolvedSalaryTaxAmount = salaryTaxInput;
        customDeductions.push({
          id: `deduct_tax_${excelRowNum}`,
          label: DEFAULT_SALARY_TAX_LABEL,
          amount: salaryTaxInput,
          systemType: 'salary_tax',
          rateDisplay: 'Manual',
          isManualOverride: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    } else if (snapshot.salaryTaxEnabled) {
      resolvedSalaryTaxAmount = autoTax.taxUsd;
      customDeductions.push({
        id: `deduct_tax_${excelRowNum}`,
        label: DEFAULT_SALARY_TAX_LABEL,
        amount: autoTax.taxUsd,
        systemType: 'salary_tax',
        rateDisplay: autoTax.rateDisplay,
        isManualOverride: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    // Final authoritative calculation
    const finalCalc = calculatePayrollBreakdown(canonicalFields, {
      employee: matchedEmployee,
      customAllowances: [],
      customDeductions,
      overtimeRecords,
      forceCalculateTotals: true,
    });

    if (finalCalc.calculationBlocked && finalCalc.calculationBlockReason) {
      if (!validationErrors.includes(finalCalc.calculationBlockReason)) {
        validationErrors.push(finalCalc.calculationBlockReason);
      }
    }

    // 10. Check locked / confirmed record protection
    const canonicalEmpId = matchedEmployee?.employeeId || rawEmpId;
    const recordKey = `${selectedMonthId}_${canonicalEmpId}`.toUpperCase();
    const existingRec = existingByKey.get(recordKey);
    const isLockedProtected = Boolean(
      existingRec &&
        (existingRec.confirmationStatus === 'confirmed' ||
          existingRec.confirmationStatus === 'locked')
    );
    if (isLockedProtected) {
      lockedProtectedCount++;
    }

    const bindingStatus = getTelegramBindingStatus(existingChatId);
    const resolvedPosition = matchedEmployee
      ? matchedEmployee.position || matchedEmployee.department || rawPosition || 'Staff'
      : rawPosition || 'Staff';

    parsedRows.push({
      rowNumber: excelRowNum,
      employeeId: canonicalEmpId,
      employeeName: matchedEmployee ? matchedEmployee.employeeName : rawEmpName || 'Unknown',
      position: resolvedPosition,
      department: resolvedPosition,
      payrollMonth: effectiveMonth,
      telegramUsername: matchedEmployee?.telegramUsername || '',
      uploadedTelegramChatId: uploadedTelegramId || undefined,
      telegramBindingStatus: bindingStatus,
      telegramConflictWarning,
      netSalary: finalCalc.netSalary,
      totalIncome: finalCalc.totalIncome,
      totalDeductions: finalCalc.totalDeductions,
      earnedBasicSalary: finalCalc.earnedBasicSalary ?? 0,
      totalOvertime: finalCalc.totalOvertime,
      totalAllowances: finalCalc.totalAllowances,
      salaryTaxAmount: resolvedSalaryTaxAmount,
      socialSecurityAmount: resolvedSocialSecurityAmount,
      expectedAttendance: finalCalc.expectedAttendance,
      actualAttendance: finalCalc.actualAttendance,
      unpaidLeaveDays: finalCalc.unpaidDays,
      importNotes: importNotes || undefined,
      fields: finalCalc.salaryFields,
      customAllowances: finalCalc.customAllowances,
      customDeductions: finalCalc.customDeductions,
      overtimeRecords: finalCalc.overtimeRecords,
      taxSnapshot: snapshot,
      matchedEmployee,
      isDuplicate,
      isLockedProtected,
      existingConfirmationStatus: existingRec?.confirmationStatus,
      validationErrors,
      isValid: validationErrors.length === 0,
    });
  }

  if (parsedRows.length === 0) {
    fileErrors.push('No payroll data rows found in the uploaded template.');
  }

  const validCount = parsedRows.filter((r) => r.isValid).length;
  const invalidCount = parsedRows.length - validCount;
  const totalIncome = roundCurrency(parsedRows.reduce((sum, r) => sum + (r.totalIncome || 0), 0));
  const totalDeductions = roundCurrency(
    parsedRows.reduce((sum, r) => sum + (r.totalDeductions || 0), 0)
  );
  const estimatedNetSalary = roundCurrency(
    parsedRows.reduce((sum, r) => sum + (r.netSalary || 0), 0)
  );

  return {
    isBilingualTemplate: true,
    detectedLanguage: lang,
    headerRowIndex: detection.headerRowIndex,
    payrollMonth: selectedMonthId,
    totalRows: parsedRows.length,
    validCount,
    invalidCount,
    duplicateCount,
    matchedEmployeesCount,
    lockedProtectedCount,
    telegramConflictCount,
    totalIncome,
    totalDeductions,
    estimatedNetSalary,
    fileErrors,
    rows: parsedRows,
    hasErrors: fileErrors.length > 0 || invalidCount > 0 || parsedRows.length === 0,
  };
}

/**
 * Converts a validated ParsedSalaryRow into a clean Firestore-ready PayrollRecord payload
 * (never contains undefined values, never overwrites Employee Telegram binding, and never
 * sets messageStatus to 'sent' or confirmationStatus to 'confirmed').
 */
export function buildPayrollRecordFromParsedRow(
  row: ParsedSalaryRow,
  monthId: string,
  payrollTaxSettings?: PayrollTaxSettings,
  nowIso = new Date().toISOString()
): Omit<PayrollRecord, 'id'> {
  const emp = row.matchedEmployee;
  // Employee Directory is authoritative for Telegram binding; never overwrite from Excel
  const tgChatId = emp?.telegramChatId || '';
  const binding = getTelegramBindingStatus(tgChatId);
  const tgUsername = emp?.telegramUsername || row.telegramUsername || '';

  const baseRec: PayrollRecord = {
    payrollRecordId: `${monthId}_${row.employeeId}`,
    employeeId: row.employeeId,
    payrollMonth: monthId,
    employeeName: emp?.employeeName || row.employeeName,
    position: emp?.position || row.position || emp?.department || row.department || 'Staff',
    department: emp?.department || row.department || emp?.position || row.position || 'Staff',
    telegramUsername: tgUsername,
    telegramChatId: tgChatId,
    telegramBindingStatus: binding,
    netSalary: row.netSalary,
    salaryFields: row.fields,
    customAllowances: row.customAllowances || [],
    customDeductions: row.customDeductions || [],
    overtimeRecords: row.overtimeRecords || [],
    ...(row.taxSnapshot ? { taxSnapshot: row.taxSnapshot } : {}),
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: nowIso,
    updatedDate: nowIso,
  };

  // If the bilingual parser already constructed taxSnapshot & system deductions,
  // applyDefaultTaxAndSocialSecurityToRecord safely preserves them (because hasExistingSnapshot is true).
  // For legacy B–AE rows (without taxSnapshot), it applies global defaults cleanly.
  if (!payrollTaxSettings) {
    return baseRec;
  }
  return applyDefaultTaxAndSocialSecurityToRecord(baseRec, payrollTaxSettings, {
    employee: emp,
    nowIso,
  });
}

// Re-export helpers for consumers/tests
export {
  hasLegacySalaryTaxField,
  hasLegacySocialSecurityField,
  parseNumericValue,
};
