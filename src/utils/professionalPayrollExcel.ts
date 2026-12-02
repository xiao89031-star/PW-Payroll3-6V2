import ExcelJS from 'exceljs';
import { Employee, PayrollRecord, PayrollTaxSettings } from '../types';
import {
  PAYROLL_KEYS,
  calculatePayrollBreakdown,
  resolveSalaryFieldValue,
  roundCurrency,
} from './payrollCalculator';
import {
  DEFAULT_PAYROLL_TAX_SETTINGS,
  isSalaryTaxDeductionItem,
  isSocialSecurityDeductionItem,
  normalizePayrollTaxSettings,
} from './payrollTaxEngine';
import {
  BilingualTemplateLanguage,
  IMPORT_NOTES_KEY,
  PROFESSIONAL_HEADERS_CN,
  PROFESSIONAL_HEADERS_EN,
  PROFESSIONAL_TEMPLATE_COLUMNS,
} from './bilingualPayrollTemplate';

export const SHEET_NAME_EN = 'English Template';
export const SHEET_NAME_ZH = '中文模板';
export const PROFESSIONAL_TITLE_TEXT = 'PRIME WAY PAYROLL';

/**
 * Exact 1-based Excel row layout (identical on both English Template and 中文模板):
 * Row 1:      PRIME WAY PAYROLL (merged A1:AI1)
 * Row 2:      Payroll Summary Header (Summary Item | Amount (USD))
 * Rows 3–7:   Payroll Summary Rows (Gross, Salary Tax, Employee NSSF, Other Deductions, Total Net Salary)
 * Row 8:      Blank spacer
 * Row 9:      Green Employee Payroll Table Header (Cols A–AI)
 * Rows 10+:   Employee Payroll Data Rows
 * Freeze:     ySplit = 9 (freezes Title + Payroll Summary + Green Table Header)
 */
export const PROFESSIONAL_TITLE_ROW = 1;
export const PROFESSIONAL_SUMMARY_HEADER_ROW = 2;
export const PROFESSIONAL_SUMMARY_START_ROW = 3;
export const PROFESSIONAL_SUMMARY_NET_ROW = 7;
export const PROFESSIONAL_HEADER_ROW = 9;
export const PROFESSIONAL_FIRST_DATA_ROW = 10;
export const PROFESSIONAL_FREEZE_YSPLIT = 9;
export const PROFESSIONAL_SUMMARY_MIN_END_ROW = 1000;

const LAST_COL_INDEX = PROFESSIONAL_TEMPLATE_COLUMNS.length; // 35 (Col AI)
const LAST_COL_LETTER = PROFESSIONAL_TEMPLATE_COLUMNS[LAST_COL_INDEX - 1].col; // 'AI'

export interface DynamicSummaryFormulas {
  totalGrossSalary: string;
  totalSalaryTax: string;
  totalEmployeeNssf: string;
  totalOtherDeductions: string;
  totalNetSalary: string;
}

/**
 * Computes the last row covered by the dynamic Summary SUMIF formulas.
 * Uses a generous floor (Row 1000, or 500 rows past the last exported employee)
 * so newly added employee rows are automatically included and deleting all
 * employee rows cleanly evaluates to $0.00 without #REF! errors.
 */
export function getSummaryFormulaEndRow(employeeRowCount: number): number {
  return Math.max(
    PROFESSIONAL_SUMMARY_MIN_END_ROW,
    PROFESSIONAL_FIRST_DATA_ROW + Math.max(0, employeeRowCount) + 500
  );
}

/**
 * Builds dynamic Excel formulas for the Payroll Summary section (Rows 3–7, Col B).
 * Keyed on Col A (Employee ID <> "") across Rows 10..endRow so that:
 * - Deleting, editing, or adding employee rows updates all 5 totals automatically
 * - Deleting all employee rows evaluates cleanly to $0.00
 * - Blank rows and Summary rows (Rows 1–9) are never included
 * - Total Other Deductions sums Cols U, V, W, X, Z ONLY — strictly excluding
 *   Employee NSSF (Col Y) and Salary Tax (Col AA)
 */
export function buildDynamicSummaryFormulas(endRow: number): DynamicSummaryFormulas {
  const start = PROFESSIONAL_FIRST_DATA_ROW;
  const end = Math.max(start, endRow);
  const idRange = `$A$${start}:$A$${end}`;
  const sumByEmployee = (colLetter: string) =>
    `SUMIF(${idRange},"<>",$${colLetter}$${start}:$${colLetter}$${end})`;

  return {
    totalGrossSalary: `ROUND(${sumByEmployee('AC')},2)`,
    totalSalaryTax: `ROUND(${sumByEmployee('AA')},2)`,
    totalEmployeeNssf: `ROUND(${sumByEmployee('Y')},2)`,
    totalOtherDeductions: `ROUND(${sumByEmployee('U')}+${sumByEmployee('V')}+${sumByEmployee('W')}+${sumByEmployee('X')}+${sumByEmployee('Z')},2)`,
    totalNetSalary: `ROUND(${sumByEmployee('AD')},2)`,
  };
}

/**
 * Formats an Employee Table header so that any parenthetical text —
 * ASCII `(...)` or full-width `（...）` — always starts on the second line.
 */
export function formatTwoLineTableHeader(header: string): string {
  const trimmed = header.trim();
  return trimmed.replace(/[ \t]*([（(])/, '\n$1');
}

function estimateHeaderLineWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    width += ch.charCodeAt(0) > 0x2e7f ? 2.1 : 1.15;
  }
  return Math.ceil(width) + 4;
}

function computeReadableHeaderColumnWidth(headerText: string, baseWidth: number): number {
  const maxLineWidth = headerText
    .split('\n')
    .reduce((max, line) => Math.max(max, estimateHeaderLineWidth(line)), 0);
  return Math.max(baseWidth, maxLineWidth);
}

const MONETARY_COL_INDICES = new Set<number>([
  5, 6, 10, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29,
]);
const QUANTITY_COL_INDICES = new Set<number>([7, 8, 9, 11, 13]);
const TEXT_COL_INDICES = new Set<number>([0, 1, 2, 3, 4, 30, 31, 32, 33]);
const EXCHANGE_RATE_COL_INDEX = 34; // Col AI

const ENGLISH_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export interface PayrollExportSummary {
  recordCount: number;
  totalGrossSalary: number;
  totalSalaryTax: number;
  totalEmployeeNssf: number;
  totalOtherDeductions: number;
  totalNetSalary: number;
  distinctExchangeRates: number[];
  hasMixedExchangeRates: boolean;
  exchangeRateDisplayEn: string;
  exchangeRateDisplayZh: string;
}

interface ExportRowData {
  employeeId: string;
  employeeName: string;
  position: string;
  telegramChatId: string;
  payrollMonth: string;
  basicSalary: number | null;
  dailyWage: number;
  expectedAttendance: number | null;
  actualAttendance: number | null;
  unpaidLeaveDays: number;
  earnedBasicSalary: number;
  otDays: number | null;
  otDailyRate: number | null;
  otHours: number | null;
  otHourlyRate: number | null;
  totalOvertime: number;
  holidaySalary: number | null;
  performanceBonus: number | null;
  otherAllowances: number | null;
  totalAllowances: number;
  cashAdvanceDeduction: number | null;
  equipmentDeduction: number | null;
  attendanceDeduction: number | null;
  businessDeduction: number | null;
  socialSecurity: number | null;
  otherDeductions: number | null;
  salaryTax: number | null;
  totalDeductions: number;
  totalIncome: number;
  netSalary: number;
  leaveRules: string;
  spouseInfo: string;
  childrenInfo: string;
  importNotes: string;
  exchangeRateKhr: number | null;
  // Summary contribution (exact saved CMS breakdown, zero double-counting)
  summaryGrossSalary: number;
  summarySalaryTax: number;
  summaryEmployeeNssf: number;
  summaryOtherDeductions: number;
  summaryNetSalary: number;
  // Whether calculated columns reconcile cleanly with row formulas
  canUseCalculatedFormulas: boolean;
}

export function formatPayrollMonthDisplay(
  lang: BilingualTemplateLanguage,
  monthId?: string | null,
  monthTitle?: string | null
): string {
  const cleanId = (monthId || '').trim();
  const cleanTitle = (monthTitle || '').trim();

  const match = cleanId.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (match) {
    const year = Number(match[1]);
    const monthNum = Number(match[2]);
    if (lang === 'en') {
      return `${ENGLISH_MONTH_NAMES[monthNum - 1]} ${year}`;
    }
    return `${year}年${monthNum}月`;
  }

  if (cleanTitle) return cleanTitle;
  if (cleanId) return cleanId;
  return 'N/A';
}

export function formatExchangeRateDisplay(rateKhr?: number | null): string {
  if (typeof rateKhr !== 'number' || !Number.isFinite(rateKhr) || rateKhr <= 0) {
    return 'N/A';
  }
  const formatted = Number.isInteger(rateKhr)
    ? rateKhr.toLocaleString('en-US', { maximumFractionDigits: 0 })
    : rateKhr.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return `1 USD = ${formatted} KHR`;
}

function resolveExportOvertimeSplit(
  reconciled: ReturnType<typeof calculatePayrollBreakdown>
): {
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

function mapPayrollRecordToExportRow(
  rec: PayrollRecord,
  monthId: string,
  emp: Employee | undefined,
  globalTaxSettings: PayrollTaxSettings
): ExportRowData {
  const reconciled = calculatePayrollBreakdown(rec.salaryFields || {}, {
    employee: emp,
    customAllowances: rec.customAllowances,
    customDeductions: rec.customDeductions,
    overtimeRecords: rec.overtimeRecords,
    fallbackNetSalary: rec.netSalary,
    forceCalculateTotals: true,
  });

  const otSplit = resolveExportOvertimeSplit(reconciled);

  // Sum custom allowances into Other Allowances (Col S) for lossless round-trip
  const otherAllowancesVal =
    reconciled.otherAllowances !== null || reconciled.customAllowancesTotal > 0
      ? roundCurrency((reconciled.otherAllowances ?? 0) + reconciled.customAllowancesTotal)
      : null;

  // Strictly separate Social Security (Employee NSSF), Salary Tax, and Other Deductions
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
  const exportSocialSecurity: number =
    hasSocialSecurityCustom || legacySocialSecurity !== null
      ? roundCurrency(socialSecurityCustom + (legacySocialSecurity ?? 0))
      : 0;

  const legacySalaryTax = reconciled.salaryTax;
  const exportSalaryTax: number =
    hasSalaryTaxCustom || legacySalaryTax !== null
      ? roundCurrency(salaryTaxCustom + (legacySalaryTax ?? 0))
      : 0;

  const legacyAdvance = reconciled.advanceSalary;
  const exportOtherDeductions: number | null =
    hasOtherCustomDeductions || (legacyAdvance !== null && legacyAdvance > 0)
      ? roundCurrency(otherCustomDeductions + (legacyAdvance ?? 0))
      : legacyAdvance === 0
      ? 0
      : null;

  const effectiveTelegramId = String(rec.telegramChatId || emp?.telegramChatId || '').trim();
  const effectiveName = rec.employeeName || emp?.employeeName || '';
  const effectivePosition =
    rec.position || rec.department || emp?.position || emp?.department || '';
  const effectiveMonth = rec.payrollMonth || monthId;

  const hasValidBreakdown = reconciled.hasBreakdownInputs && !reconciled.calculationBlocked;
  const resolvedNet = hasValidBreakdown ? reconciled.netSalary : roundCurrency(rec.netSalary || 0);
  const resolvedGross = hasValidBreakdown
    ? reconciled.totalIncome
    : roundCurrency(rec.netSalary || 0);
  const resolvedTotalDeductions = hasValidBreakdown ? reconciled.totalDeductions : 0;

  // Exact saved CMS components for summary (strictly non-overlapping, zero double-counting)
  const summarySalaryTax = hasValidBreakdown ? roundCurrency(exportSalaryTax ?? 0) : 0;
  const summaryEmployeeNssf = hasValidBreakdown ? roundCurrency(exportSocialSecurity ?? 0) : 0;
  const summaryOtherDeductions = hasValidBreakdown
    ? roundCurrency(
        (reconciled.reserveFundDeduction ?? 0) +
          (reconciled.equipmentDeduction ?? 0) +
          (reconciled.attendanceDeduction ?? 0) +
          (reconciled.businessDeduction ?? 0) +
          (exportOtherDeductions ?? 0)
      )
    : 0;

  const basicSalaryVal = reconciled.basicSalary ?? (hasValidBreakdown ? 0 : resolvedNet);

  // Resolve record's applied Exchange Rate (preserving individual override when present)
  const snapshotRate = rec.taxSnapshot?.exchangeRateKhr;
  const effectiveExchangeRate =
    typeof snapshotRate === 'number' && Number.isFinite(snapshotRate) && snapshotRate > 0
      ? snapshotRate
      : globalTaxSettings.exchangeRateKhr;

  const leaveRules = resolveSalaryFieldValue(rec.salaryFields, PAYROLL_KEYS.LEAVE_RULES);
  const spouseInfo = resolveSalaryFieldValue(rec.salaryFields, PAYROLL_KEYS.SPOUSE_INFO);
  const childrenInfo = resolveSalaryFieldValue(rec.salaryFields, PAYROLL_KEYS.CHILDREN_INFO);
  const importNotes = rec.salaryFields?.[IMPORT_NOTES_KEY];

  // Verify whether standard Excel row formulas match saved CMS values to within 1 cent
  const expectedEarnedBasic =
    reconciled.expectedAttendance !== null &&
    reconciled.expectedAttendance > 0 &&
    reconciled.actualAttendance !== null
      ? roundCurrency(((basicSalaryVal ?? 0) / reconciled.expectedAttendance) * reconciled.actualAttendance)
      : roundCurrency(basicSalaryVal ?? 0);
  const formulaOvertime = roundCurrency(
    (otSplit.otDays ?? 0) * (otSplit.otDailyRate ?? 0) +
      (otSplit.otHours ?? 0) * (otSplit.otHourlyRate ?? 0)
  );
  const formulaAllowances = roundCurrency(
    (reconciled.holidayPay ?? 0) + (reconciled.performanceBonus ?? 0) + (otherAllowancesVal ?? 0)
  );
  const formulaTotalIncome = roundCurrency(expectedEarnedBasic + formulaOvertime + formulaAllowances);
  const formulaTotalDeductions = roundCurrency(
    (reconciled.reserveFundDeduction ?? 0) +
      (reconciled.equipmentDeduction ?? 0) +
      (reconciled.attendanceDeduction ?? 0) +
      (reconciled.businessDeduction ?? 0) +
      (exportSocialSecurity ?? 0) +
      (exportOtherDeductions ?? 0) +
      (exportSalaryTax ?? 0)
  );
  const formulaNet = roundCurrency(formulaTotalIncome - formulaTotalDeductions);

  const canUseCalculatedFormulas =
    hasValidBreakdown &&
    Math.abs(formulaTotalIncome - resolvedGross) < 0.015 &&
    Math.abs(formulaTotalDeductions - resolvedTotalDeductions) < 0.015 &&
    Math.abs(formulaNet - resolvedNet) < 0.015;

  return {
    employeeId: rec.employeeId || '',
    employeeName: effectiveName,
    position: effectivePosition,
    telegramChatId: effectiveTelegramId,
    payrollMonth: effectiveMonth,
    basicSalary: basicSalaryVal,
    dailyWage: reconciled.dailyWage ?? 0,
    expectedAttendance: reconciled.expectedAttendance,
    actualAttendance: reconciled.actualAttendance,
    unpaidLeaveDays: reconciled.unpaidDays ?? 0,
    earnedBasicSalary: reconciled.earnedBasicSalary ?? basicSalaryVal ?? 0,
    otDays: otSplit.otDays,
    otDailyRate: otSplit.otDailyRate,
    otHours: otSplit.otHours,
    otHourlyRate: otSplit.otHourlyRate,
    totalOvertime: reconciled.totalOvertime,
    holidaySalary: reconciled.holidayPay,
    performanceBonus: reconciled.performanceBonus,
    otherAllowances: otherAllowancesVal,
    totalAllowances: reconciled.totalAllowances,
    cashAdvanceDeduction: reconciled.reserveFundDeduction,
    equipmentDeduction: reconciled.equipmentDeduction,
    attendanceDeduction: reconciled.attendanceDeduction,
    businessDeduction: reconciled.businessDeduction,
    socialSecurity: exportSocialSecurity,
    otherDeductions: exportOtherDeductions,
    salaryTax: exportSalaryTax,
    totalDeductions: resolvedTotalDeductions,
    totalIncome: resolvedGross,
    netSalary: resolvedNet,
    leaveRules: leaveRules !== undefined && leaveRules !== null ? String(leaveRules) : '',
    spouseInfo: spouseInfo !== undefined && spouseInfo !== null ? String(spouseInfo) : '',
    childrenInfo: childrenInfo !== undefined && childrenInfo !== null ? String(childrenInfo) : '',
    importNotes: importNotes !== undefined && importNotes !== null ? String(importNotes) : '',
    exchangeRateKhr: effectiveExchangeRate,
    summaryGrossSalary: resolvedGross,
    summarySalaryTax,
    summaryEmployeeNssf,
    summaryOtherDeductions,
    summaryNetSalary: resolvedNet,
    canUseCalculatedFormulas,
  };
}

/**
 * Pure summary aggregator using actual saved CMS payroll calculation results.
 * Guarantees:
 * - Zero independent tax/NSSF recalculation in Excel
 * - Zero double-counting of deductions
 * - Total Other Deductions strictly excludes Salary Tax and Employee NSSF
 * - Total Net Salary matches CMS Net Salary total
 * - Mixed individual employee exchange rates are explicitly detected & disclosed
 */
export function computePayrollExportSummary(
  records: PayrollRecord[],
  employees?: Employee[],
  payrollTaxSettings?: PayrollTaxSettings
): PayrollExportSummary {
  const taxSettings = normalizePayrollTaxSettings(
    payrollTaxSettings || DEFAULT_PAYROLL_TAX_SETTINGS
  );
  const empById = new Map<string, Employee>();
  (employees || []).forEach((e) => {
    if (e.employeeId) empById.set(e.employeeId.trim().toUpperCase(), e);
  });

  const mappedRows = records.map((rec) => {
    const emp = empById.get((rec.employeeId || '').trim().toUpperCase());
    return mapPayrollRecordToExportRow(rec, rec.payrollMonth || '', emp, taxSettings);
  });

  return aggregateExportRowsSummary(mappedRows);
}

function aggregateExportRowsSummary(rows: ExportRowData[]): PayrollExportSummary {
  let totalGross = 0;
  let totalTax = 0;
  let totalNssf = 0;
  let totalOtherDed = 0;
  let totalNet = 0;
  const distinctRatesSet = new Set<number>();

  for (const row of rows) {
    totalGross += row.summaryGrossSalary;
    totalTax += row.summarySalaryTax;
    totalNssf += row.summaryEmployeeNssf;
    totalOtherDed += row.summaryOtherDeductions;
    totalNet += row.summaryNetSalary;
    if (
      typeof row.exchangeRateKhr === 'number' &&
      Number.isFinite(row.exchangeRateKhr) &&
      row.exchangeRateKhr > 0
    ) {
      distinctRatesSet.add(row.exchangeRateKhr);
    }
  }

  const distinctExchangeRates = Array.from(distinctRatesSet).sort((a, b) => a - b);
  const hasMixedExchangeRates = distinctExchangeRates.length > 1;

  let exchangeRateDisplayEn = 'N/A';
  let exchangeRateDisplayZh = 'N/A';

  if (hasMixedExchangeRates) {
    exchangeRateDisplayEn = 'Individual employee rates apply (see Exchange Rate column)';
    exchangeRateDisplayZh = '适用员工个人汇率（详见汇率列）';
  } else if (distinctExchangeRates.length === 1) {
    const formatted = formatExchangeRateDisplay(distinctExchangeRates[0]);
    exchangeRateDisplayEn = formatted;
    exchangeRateDisplayZh = formatted;
  }

  return {
    recordCount: rows.length,
    totalGrossSalary: roundCurrency(totalGross),
    totalSalaryTax: roundCurrency(totalTax),
    totalEmployeeNssf: roundCurrency(totalNssf),
    totalOtherDeductions: roundCurrency(totalOtherDed),
    totalNetSalary: roundCurrency(totalNet),
    distinctExchangeRates,
    hasMixedExchangeRates,
    exchangeRateDisplayEn,
    exchangeRateDisplayZh,
  };
}

function getRowFormulas(excelRowNum: number, guarded: boolean): Record<number, string> {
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

const BORDER_THIN_SLATE: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFCBD5E1' },
};

const BORDER_THIN_DATA: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFE2E8F0' },
};

const BORDER_HEADER_GREEN: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FF14532D' },
};

function populateProfessionalWorksheet(
  ws: ExcelJS.Worksheet,
  lang: BilingualTemplateLanguage,
  params: {
    mode: 'template' | 'export';
    summary: PayrollExportSummary | null;
    exportRows: ExportRowData[];
    prefillBlankRows: number;
  }
): void {
  const isZh = lang === 'cn';
  const rawHeaders = isZh ? PROFESSIONAL_HEADERS_CN : PROFESSIONAL_HEADERS_EN;
  const isExportMode = params.mode === 'export';
  const headers = isExportMode ? rawHeaders.map(formatTwoLineTableHeader) : rawHeaders;

  // Set clean readable column widths (Col A = 30 so "Total Other Deductions" fits with room to spare;
  // in Export mode also ensure every 2-line header fits without horizontal clipping or extra wrapping)
  ws.columns = PROFESSIONAL_TEMPLATE_COLUMNS.map((col, idx) => {
    const baseWidth = idx === 0 ? 30 : idx === 1 ? 24 : col.width;
    return {
      key: col.key,
      width: isExportMode ? computeReadableHeaderColumnWidth(headers[idx], baseWidth) : baseWidth,
    };
  });

  // =========================================================================
  // 1. TOP TITLE (Row 1 — merged A1:AI1, large bold dark text)
  // =========================================================================
  ws.mergeCells(`A${PROFESSIONAL_TITLE_ROW}:${LAST_COL_LETTER}${PROFESSIONAL_TITLE_ROW}`);
  const titleRow = ws.getRow(PROFESSIONAL_TITLE_ROW);
  titleRow.height = 36;
  const titleCell = ws.getCell(`A${PROFESSIONAL_TITLE_ROW}`);
  titleCell.value = PROFESSIONAL_TITLE_TEXT;
  titleCell.font = {
    name: 'Calibri',
    size: 18,
    bold: true,
    color: { argb: 'FF0F172A' },
  };
  titleCell.alignment = {
    vertical: 'middle',
    horizontal: 'left',
  };
  titleCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFFFFFFF' },
  };
  // Apply bottom green accent border across the merged title band
  for (let c = 1; c <= LAST_COL_INDEX; c++) {
    const cell = titleRow.getCell(c);
    cell.border = {
      bottom: { style: 'medium', color: { argb: 'FF166534' } },
    };
  }

  // =========================================================================
  // 2. PAYROLL SUMMARY (Rows 2–7 — TWO COLUMNS ONLY: Col A & Col B; NO Taxable Salary)
  // =========================================================================
  const summaryHeaderRow = ws.getRow(PROFESSIONAL_SUMMARY_HEADER_ROW);
  summaryHeaderRow.height = 24;

  const sumHeaderLabel = summaryHeaderRow.getCell(1);
  sumHeaderLabel.value = isZh ? '统计项目' : 'Summary Item';
  sumHeaderLabel.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF14532D' } };
  sumHeaderLabel.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFDCFCE7' },
  };
  sumHeaderLabel.alignment = { vertical: 'middle', horizontal: 'left' };
  sumHeaderLabel.border = {
    top: BORDER_HEADER_GREEN,
    bottom: BORDER_HEADER_GREEN,
    left: BORDER_HEADER_GREEN,
    right: BORDER_THIN_SLATE,
  };

  const sumHeaderAmt = summaryHeaderRow.getCell(2);
  sumHeaderAmt.value = isZh ? '金额（USD）' : 'Amount (USD)';
  sumHeaderAmt.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF14532D' } };
  sumHeaderAmt.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFDCFCE7' },
  };
  sumHeaderAmt.alignment = { vertical: 'middle', horizontal: 'right' };
  sumHeaderAmt.border = {
    top: BORDER_HEADER_GREEN,
    bottom: BORDER_HEADER_GREEN,
    left: BORDER_THIN_SLATE,
    right: BORDER_HEADER_GREEN,
  };

  const isTemplate = params.mode === 'template';
  const summaryEndRow = getSummaryFormulaEndRow(params.exportRows.length);
  const summaryFormulas = buildDynamicSummaryFormulas(summaryEndRow);

  const summaryRows: Array<{
    label: string;
    formula: string;
    cachedResult: number;
    isEmphasized?: boolean;
  }> = [
    {
      label: isZh ? '税前工资总额' : 'Total Gross Salary',
      formula: summaryFormulas.totalGrossSalary,
      cachedResult: params.summary?.totalGrossSalary ?? 0,
    },
    {
      label: isZh ? '工资税总额' : 'Total Salary Tax',
      formula: summaryFormulas.totalSalaryTax,
      cachedResult: params.summary?.totalSalaryTax ?? 0,
    },
    {
      label: isZh ? '员工社保总额（NSSF）' : 'Total Employee NSSF',
      formula: summaryFormulas.totalEmployeeNssf,
      cachedResult: params.summary?.totalEmployeeNssf ?? 0,
    },
    {
      label: isZh ? '其他扣款总额' : 'Total Other Deductions',
      formula: summaryFormulas.totalOtherDeductions,
      cachedResult: params.summary?.totalOtherDeductions ?? 0,
    },
    {
      label: isZh ? '实发工资总额' : 'Total Net Salary',
      formula: summaryFormulas.totalNetSalary,
      cachedResult: params.summary?.totalNetSalary ?? 0,
      isEmphasized: true,
    },
  ];

  summaryRows.forEach((item, offset) => {
    const r = PROFESSIONAL_SUMMARY_START_ROW + offset;
    const row = ws.getRow(r);
    row.height = item.isEmphasized ? 26 : 21;

    const labelCell = row.getCell(1);
    labelCell.value = item.label;
    labelCell.font = {
      name: 'Calibri',
      size: item.isEmphasized ? 11 : 10,
      bold: true,
      color: { argb: item.isEmphasized ? 'FF14532D' : 'FF1E293B' },
    };
    labelCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: item.isEmphasized ? 'FFDCFCE7' : offset % 2 === 0 ? 'FFFFFFFF' : 'FFF8FAFC' },
    };
    labelCell.alignment = { vertical: 'middle', horizontal: 'left' };
    labelCell.border = {
      top: item.isEmphasized ? { style: 'thin', color: { argb: 'FF166534' } } : BORDER_THIN_SLATE,
      bottom: item.isEmphasized
        ? { style: 'medium', color: { argb: 'FF166534' } }
        : BORDER_THIN_SLATE,
      left: BORDER_THIN_SLATE,
      right: BORDER_THIN_SLATE,
    };

    const valCell = row.getCell(2);
    if (isTemplate) {
      valCell.value = 'N/A';
    } else {
      valCell.value = {
        formula: item.formula,
        result: item.cachedResult,
      };
      valCell.numFmt = '$#,##0.00';
    }
    valCell.font = {
      name: 'Calibri',
      size: item.isEmphasized ? 11 : 10,
      bold: Boolean(item.isEmphasized),
      color: {
        argb: isTemplate
          ? item.isEmphasized
            ? 'FF14532D'
            : 'FF64748B'
          : item.isEmphasized
          ? 'FF14532D'
          : 'FF0F172A',
      },
    };
    valCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: item.isEmphasized ? 'FFDCFCE7' : offset % 2 === 0 ? 'FFFFFFFF' : 'FFF8FAFC' },
    };
    valCell.alignment = { vertical: 'middle', horizontal: 'right' };
    valCell.border = {
      top: item.isEmphasized ? { style: 'thin', color: { argb: 'FF166534' } } : BORDER_THIN_SLATE,
      bottom: item.isEmphasized
        ? { style: 'medium', color: { argb: 'FF166534' } }
        : BORDER_THIN_SLATE,
      left: BORDER_THIN_SLATE,
      right: BORDER_THIN_SLATE,
    };
  });

  // Row 8 blank spacer
  ws.getRow(PROFESSIONAL_SUMMARY_NET_ROW + 1).height = 14;

  // =========================================================================
  // 3. GREEN EMPLOYEE PAYROLL TABLE HEADER (Row 9, Cols A–AI)
  // =========================================================================
  const headerRow = ws.getRow(PROFESSIONAL_HEADER_ROW);
  headerRow.height = isExportMode ? 40 : 36;

  headers.forEach((headerText, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = headerText;
    cell.font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF166534' },
    };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = {
      top: BORDER_HEADER_GREEN,
      bottom: BORDER_HEADER_GREEN,
      left: BORDER_HEADER_GREEN,
      right: BORDER_HEADER_GREEN,
    };
  });

  // =========================================================================
  // 5. FREEZE PANES — Freeze Title + Payroll Info + Payroll Summary + Green Table Header
  // =========================================================================
  ws.views = [
    {
      state: 'frozen',
      ySplit: PROFESSIONAL_FREEZE_YSPLIT,
      topLeftCell: `A${PROFESSIONAL_FIRST_DATA_ROW}`,
      activeCell: `A${PROFESSIONAL_FIRST_DATA_ROW}`,
      showGridLines: true,
    },
  ];

  // =========================================================================
  // 6. EMPLOYEE ROWS (Row 15+)
  // =========================================================================
  const applyDataRowBaseStyle = (row: ExcelJS.Row, rowIndexZeroBased: number) => {
    row.height = 22;
    const isAltRow = rowIndexZeroBased % 2 === 1;
    const bgArgb = isAltRow ? 'FFF3F4F6' : 'FFFFFFFF';

    for (let c = 0; c < LAST_COL_INDEX; c++) {
      const cell = row.getCell(c + 1);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: bgArgb },
      };
      cell.font = {
        name: 'Calibri',
        size: 10,
        bold: c === 29, // Subtle emphasis on Net Salary column
        color: { argb: c === 29 ? 'FF14532D' : 'FF0F172A' },
      };
      cell.border = {
        top: BORDER_THIN_DATA,
        bottom: BORDER_THIN_DATA,
        left: BORDER_THIN_DATA,
        right: BORDER_THIN_DATA,
      };

      if (MONETARY_COL_INDICES.has(c)) {
        cell.numFmt = '$#,##0.00';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (QUANTITY_COL_INDICES.has(c)) {
        cell.numFmt = 'General';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (c === EXCHANGE_RATE_COL_INDEX) {
        cell.numFmt = '#,##0';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (TEXT_COL_INDICES.has(c)) {
        cell.numFmt = '@';
        cell.alignment = {
          vertical: 'middle',
          horizontal: c === 4 ? 'center' : 'left',
        };
      }
    }
  };

  if (params.mode === 'template') {
    // Blank pre-formatted template rows (ZERO fake employee records!)
    for (let i = 0; i < params.prefillBlankRows; i++) {
      const excelRowNum = PROFESSIONAL_FIRST_DATA_ROW + i;
      const row = ws.getRow(excelRowNum);
      applyDataRowBaseStyle(row, i);

      // Guarded formulas for calculated columns (remain blank while Employee ID is empty)
      const formulas = getRowFormulas(excelRowNum, true);
      for (const [colIdxStr, formula] of Object.entries(formulas)) {
        const colIdx = Number(colIdxStr);
        const cell = row.getCell(colIdx + 1);
        cell.value = { formula };
      }
    }
    return;
  }

  // Export mode: write exact saved CMS payroll rows
  params.exportRows.forEach((data, idx) => {
    const excelRowNum = PROFESSIONAL_FIRST_DATA_ROW + idx;
    const row = ws.getRow(excelRowNum);
    applyDataRowBaseStyle(row, idx);

    const formulas = getRowFormulas(excelRowNum, false);

    const setText = (colIdx: number, val: string) => {
      const cell = row.getCell(colIdx + 1);
      cell.value = val;
      cell.numFmt = '@';
    };

    const setNum = (colIdx: number, val: number | null) => {
      if (val === null || val === undefined || !Number.isFinite(val)) return;
      row.getCell(colIdx + 1).value = val;
    };

    const setCalc = (colIdx: number, savedValue: number) => {
      const cell = row.getCell(colIdx + 1);
      if (data.canUseCalculatedFormulas && formulas[colIdx]) {
        cell.value = { formula: formulas[colIdx], result: savedValue };
      } else {
        cell.value = savedValue;
      }
    };

    // A–E: Employee & Month Info (Telegram ID strictly text)
    setText(0, data.employeeId);
    setText(1, data.employeeName);
    setText(2, data.position);
    setText(3, data.telegramChatId);
    setText(4, data.payrollMonth);

    // F–K: Basic Salary & Attendance
    setNum(5, data.basicSalary);
    setCalc(6, data.dailyWage);
    setNum(7, data.expectedAttendance);
    setNum(8, data.actualAttendance);
    setCalc(9, data.unpaidLeaveDays);
    setCalc(10, data.earnedBasicSalary);

    // L–P: Overtime
    setNum(11, data.otDays);
    setNum(12, data.otDailyRate);
    setNum(13, data.otHours);
    setNum(14, data.otHourlyRate);
    setCalc(15, data.totalOvertime);

    // Q–T: Allowances
    setNum(16, data.holidaySalary);
    setNum(17, data.performanceBonus);
    setNum(18, data.otherAllowances);
    setCalc(19, data.totalAllowances);

    // U–AB: Deductions (Salary Tax & Employee NSSF written as exact saved CMS values — NEVER recalculated)
    setNum(20, data.cashAdvanceDeduction);
    setNum(21, data.equipmentDeduction);
    setNum(22, data.attendanceDeduction);
    setNum(23, data.businessDeduction);
    setNum(24, data.socialSecurity);
    setNum(25, data.otherDeductions);
    setNum(26, data.salaryTax);
    setCalc(27, data.totalDeductions);

    // AC–AD: Income & Net Salary
    setCalc(28, data.totalIncome);
    setCalc(29, data.netSalary);

    // AE–AH: Reference & Notes
    setText(30, data.leaveRules);
    setText(31, data.spouseInfo);
    setText(32, data.childrenInfo);
    setText(33, data.importNotes);

    // AI: Applied Exchange Rate (KHR) — preserves individual employee override
    setNum(EXCHANGE_RATE_COL_INDEX, data.exchangeRateKhr);
  });
}

export interface ProfessionalTemplateOptions {
  monthId?: string | null;
  monthTitle?: string | null;
  exchangeRateKhr?: number | null;
  prefillBlankRows?: number;
}

/**
 * Builds the approved 2-worksheet professional Excel Template workbook:
 * - Worksheet 1: "English Template"
 * - Worksheet 2: "中文模板"
 * Contains ZERO fake employee records, displays N/A for unavailable summary values,
 * and preserves full CMS import compatibility.
 */
export async function buildProfessionalTemplateWorkbook(
  options?: ProfessionalTemplateOptions
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Prime Way Payroll CMS';
  wb.created = new Date();

  const prefillBlankRows = options?.prefillBlankRows ?? 50;

  const wsEn = wb.addWorksheet(SHEET_NAME_EN);
  populateProfessionalWorksheet(wsEn, 'en', {
    mode: 'template',
    summary: null,
    exportRows: [],
    prefillBlankRows,
  });

  const wsZh = wb.addWorksheet(SHEET_NAME_ZH);
  populateProfessionalWorksheet(wsZh, 'cn', {
    mode: 'template',
    summary: null,
    exportRows: [],
    prefillBlankRows,
  });

  return wb;
}

export async function buildProfessionalTemplateWorkbookBuffer(
  options?: ProfessionalTemplateOptions
): Promise<ArrayBuffer> {
  const wb = await buildProfessionalTemplateWorkbook(options);
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export interface ProfessionalExportOptions {
  monthId: string;
  monthTitle?: string | null;
  records: PayrollRecord[];
  employees?: Employee[];
  payrollTaxSettings?: PayrollTaxSettings;
}

/**
 * Builds the approved 2-worksheet professional Payroll Export workbook:
 * - Worksheet 1: "English Template"
 * - Worksheet 2: "中文模板"
 * Populates actual saved CMS payroll records, accurate 2-column Payroll Summary
 * (no Taxable Salary, no double-counting), individual Exchange Rate Overrides,
 * green styled table headers, alternating rows, text-safe Telegram IDs, and Freeze Panes.
 */
export async function buildProfessionalExportWorkbook(
  options: ProfessionalExportOptions
): Promise<{ workbook: ExcelJS.Workbook; summary: PayrollExportSummary }> {
  const taxSettings = normalizePayrollTaxSettings(
    options.payrollTaxSettings || DEFAULT_PAYROLL_TAX_SETTINGS
  );
  const empById = new Map<string, Employee>();
  (options.employees || []).forEach((e) => {
    if (e.employeeId) empById.set(e.employeeId.trim().toUpperCase(), e);
  });

  const exportRows = options.records.map((rec) => {
    const emp = empById.get((rec.employeeId || '').trim().toUpperCase());
    return mapPayrollRecordToExportRow(rec, options.monthId, emp, taxSettings);
  });

  const summary = aggregateExportRowsSummary(exportRows);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Prime Way Payroll CMS';
  wb.created = new Date();
  wb.calcProperties = { fullCalcOnLoad: true };

  const wsEn = wb.addWorksheet(SHEET_NAME_EN);
  populateProfessionalWorksheet(wsEn, 'en', {
    mode: 'export',
    summary,
    exportRows,
    prefillBlankRows: 0,
  });

  const wsZh = wb.addWorksheet(SHEET_NAME_ZH);
  populateProfessionalWorksheet(wsZh, 'cn', {
    mode: 'export',
    summary,
    exportRows,
    prefillBlankRows: 0,
  });

  return { workbook: wb, summary };
}

export async function buildProfessionalExportWorkbookBuffer(
  options: ProfessionalExportOptions
): Promise<{ buffer: ArrayBuffer; summary: PayrollExportSummary }> {
  const { workbook, summary } = await buildProfessionalExportWorkbook(options);
  const buffer = (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
  return { buffer, summary };
}

export function getProfessionalTemplateFilename(): string {
  return 'PrimeWay_Payroll_Template.xlsx';
}

export function getProfessionalExportFilename(monthId: string): string {
  const safeMonth = (monthId || 'export').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `PrimeWay_Payroll_${safeMonth}.xlsx`;
}

function triggerXlsxDownload(buffer: ArrayBuffer, filename: string): void {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, 250);
}

export async function downloadProfessionalPayrollTemplate(
  options?: ProfessionalTemplateOptions
): Promise<void> {
  const buffer = await buildProfessionalTemplateWorkbookBuffer(options);
  triggerXlsxDownload(buffer, getProfessionalTemplateFilename());
}

export async function exportProfessionalPayrollToExcel(
  options: ProfessionalExportOptions
): Promise<PayrollExportSummary> {
  const { buffer, summary } = await buildProfessionalExportWorkbookBuffer(options);
  triggerXlsxDownload(buffer, getProfessionalExportFilename(options.monthId));
  return summary;
}
