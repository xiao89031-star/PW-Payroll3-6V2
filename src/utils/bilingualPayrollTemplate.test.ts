import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { Employee, PayrollRecord } from '../types';
import {
  BILINGUAL_HEADERS_CN,
  BILINGUAL_HEADERS_EN,
  BILINGUAL_TEMPLATE_COLUMNS,
  buildBilingualExportWorkbook,
  buildBilingualTemplateWorkbook,
  buildPayrollRecordFromParsedRow,
  detectBilingualPayrollTemplate,
  extractSheetRowsPreservingText,
  parseAndValidateBilingualPayrollSheet,
} from './bilingualPayrollTemplate';
import { parseCSVToRows } from './excelParser';
import { mergeImportedPayrollRecords } from './payrollCalculator';
import { DEFAULT_PAYROLL_TAX_SETTINGS } from './payrollTaxEngine';
import {
  formatTelegramSalaryDetails,
  formatTelegramSalaryNotification,
} from './telegramHelpers';

const TEST_EMPLOYEES: Employee[] = [
  {
    id: 'emp-1',
    employeeId: 'EMP001',
    employeeName: 'Sokha Meng',
    position: 'Senior Engineer',
    department: 'Engineering',
    telegramUsername: '@sokha_dev',
    telegramChatId: '619876543210987',
    abaAccount: '001 234 567',
    abaAccountName: 'SOKHA MENG',
    status: 'active',
    createdDate: '2026-01-01T00:00:00.000Z',
    updatedDate: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'emp-2',
    employeeId: 'EMP002',
    employeeName: 'Li Wei',
    position: 'Product Lead',
    department: 'Product',
    telegramUsername: '@liwei_pm',
    telegramChatId: '7788990011',
    abaAccount: '002 987 654',
    abaAccountName: 'LI WEI',
    status: 'active',
    createdDate: '2026-01-01T00:00:00.000Z',
    updatedDate: '2026-01-01T00:00:00.000Z',
  },
];

function workbookToRowsViaBinary(wb: XLSX.WorkBook): unknown[][] {
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const reloaded = XLSX.read(buf, { type: 'buffer' });
  const sheet = reloaded.Sheets[reloaded.SheetNames[0]];
  return extractSheetRowsPreservingText(sheet);
}

// Test 1 & 2: Download Chinese & English templates match user's approved CSV files 100%
test('Test 1 & 2: Chinese and English templates match exact 34 approved headers and include Excel formulas', () => {
  const cnCsvPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/PrimeWay_CMS_Payroll_Template_CN_760acefd.csv'
  );
  const enCsvPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/PrimeWay_CMS_Payroll_Template_EN_323cab52.csv'
  );

  const cnCsvRows = parseCSVToRows(fs.readFileSync(cnCsvPath, 'utf-8'));
  const enCsvRows = parseCSVToRows(fs.readFileSync(enCsvPath, 'utf-8'));

  assert.equal(BILINGUAL_TEMPLATE_COLUMNS.length, 34);
  assert.deepEqual(cnCsvRows[0], BILINGUAL_HEADERS_CN);
  assert.deepEqual(enCsvRows[0], BILINGUAL_HEADERS_EN);

  const cnWb = buildBilingualTemplateWorkbook('cn');
  const enWb = buildBilingualTemplateWorkbook('en');

  const cnRows = workbookToRowsViaBinary(cnWb);
  const enRows = workbookToRowsViaBinary(enWb);

  assert.deepEqual(cnRows[0], BILINGUAL_HEADERS_CN);
  assert.deepEqual(enRows[0], BILINGUAL_HEADERS_EN);

  // Verify formulas exist in row 2 for G, J, K, P, T, AB, AC, AD
  const cnSheet = cnWb.Sheets[cnWb.SheetNames[0]];
  assert.ok(cnSheet['G2']?.f?.includes('F2/H2'));
  assert.ok(cnSheet['J2']?.f?.includes('H2-I2'));
  assert.ok(cnSheet['K2']?.f?.includes('(F2/H2)*I2'));
  assert.ok(cnSheet['P2']?.f?.includes('(L2*M2)+(N2*O2)'));
  assert.ok(cnSheet['T2']?.f?.includes('SUM(Q2:S2)'));
  assert.ok(cnSheet['AB2']?.f?.includes('SUM(U2:AA2)'));
  assert.ok(cnSheet['AC2']?.f?.includes('K2+P2+T2'));
  assert.ok(cnSheet['AD2']?.f?.includes('AC2-AB2'));

  // Verify text formatting on Telegram ID (D2)
  assert.equal(cnSheet['D2']?.z, '@');

  // Verify language detection works on exact CSV and generated XLSX headers
  assert.equal(detectBilingualPayrollTemplate(cnCsvRows).detectedLanguage, 'cn');
  assert.equal(detectBilingualPayrollTemplate(enCsvRows).detectedLanguage, 'en');
  assert.equal(detectBilingualPayrollTemplate(cnRows).exactMatch, true);
  assert.equal(detectBilingualPayrollTemplate(enRows).exactMatch, true);
});

// Test 3 & 4: Upload Chinese & English templates with identical data -> identical CMS results
test('Test 3 & 4: Chinese and English payroll imports produce 100% identical calculated payroll records', () => {
  const sampleDataRow = [
    'EMP001', // A: Employee ID
    'Sokha Meng', // B: Name
    'Senior Engineer', // C: Position
    '619876543210987', // D: Telegram ID
    '2027-01', // E: Payroll Month
    650, // F: Basic Salary
    '', // G: Daily Wage (calculated)
    26, // H: Expected Attendance
    25.5, // I: Actual Attendance (half-day unpaid leave = 0.5d)
    '', // J: Unpaid Leave Days (calculated)
    '', // K: Earned Basic Salary (calculated: 650/26 * 25.5 = 637.50)
    1, // L: Overtime Days
    30, // M: Overtime Daily Rate -> $30
    2, // N: Overtime Hours
    5, // O: Overtime Hourly Rate -> $10 (Total OT = $40)
    '', // P: Total Overtime
    20, // Q: Holiday Salary
    50, // R: Performance Bonus
    10, // S: Other Allowances (Total Allowances = $80)
    '', // T: Total Allowances
    15, // U: Cash Advance Deduction
    5, // V: Equipment Deduction
    0, // W: Attendance Deduction
    0, // X: Business Deduction
    '', // Y: Social Security (blank -> CMS applies default បសស $6.00)
    10, // Z: Other Deductions
    '', // AA: Salary Tax (blank -> CMS auto-calculates progressive tax on $757.50 = 3,030,000 KHR)
    '', // AB: Total Deductions
    '', // AC: Total Income
    '', // AD: Net Salary
    '18 days/year', // AE: Leave Rules
    '1', // AF: Spouse
    '2', // AG: Children
    'January import batch', // AH: Import Notes
  ];

  const fixedNow = '2027-01-25T10:00:00.000Z';
  const cnPreview = parseAndValidateBilingualPayrollSheet(
    [BILINGUAL_HEADERS_CN, sampleDataRow],
    {
      selectedMonthId: '2027-01',
      employees: TEST_EMPLOYEES,
      payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
      nowIso: fixedNow,
    }
  );
  const enPreview = parseAndValidateBilingualPayrollSheet(
    [BILINGUAL_HEADERS_EN, sampleDataRow],
    {
      selectedMonthId: '2027-01',
      employees: TEST_EMPLOYEES,
      payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
      nowIso: fixedNow,
    }
  );

  assert.equal(cnPreview.detectedLanguage, 'cn');
  assert.equal(enPreview.detectedLanguage, 'en');
  assert.equal(cnPreview.hasErrors, false);
  assert.equal(enPreview.hasErrors, false);

  const cnRow = cnPreview.rows[0];
  const enRow = enPreview.rows[0];

  // Expected math:
  // Earned Basic = (650 / 26) * 25.5 = 637.50
  // Total Overtime = 1*30 + 2*5 = 40.00
  // Total Allowances = 20 + 50 + 10 = 80.00
  // Total Income = 637.50 + 40 + 80 = 757.50 USD = 3,030,000 KHR (at 4,000)
  // Progressive Tax:
  //   0 - 1,500,000 @ 0% = 0
  //   1,500,001 - 2,000,000 (500,000) @ 5% = 25,000 KHR
  //   2,000,001 - 3,030,000 (1,030,000) @ 10% = 103,000 KHR
  //   Total Tax = 128,000 KHR / 4,000 = $32.00
  // Deductions = 15 (Cash Adv) + 5 (Equip) + 0 + 0 + 6 (បសស) + 10 (Other) + 32 (Tax) = $68.00
  // Net Salary = 757.50 - 68.00 = $689.50
  assert.equal(cnRow.earnedBasicSalary, 637.5);
  assert.equal(cnRow.unpaidLeaveDays, 0.5);
  assert.equal(cnRow.totalOvertime, 40);
  assert.equal(cnRow.totalAllowances, 80);
  assert.equal(cnRow.totalIncome, 757.5);
  assert.equal(cnRow.salaryTaxAmount, 32);
  assert.equal(cnRow.socialSecurityAmount, 6);
  assert.equal(cnRow.totalDeductions, 68);
  assert.equal(cnRow.netSalary, 689.5);

  // Confirm English produces 100% identical PayrollRecord
  const cnRecord = buildPayrollRecordFromParsedRow(cnRow, '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS, fixedNow);
  const enRecord = buildPayrollRecordFromParsedRow(enRow, '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS, fixedNow);
  assert.deepEqual(cnRecord, enRecord);
});

// Test 5, 6, 7 & 8: Export Chinese & English Excel workbooks and re-import round-trip identically
test('Test 5–8: Export CN/EN Excel workbooks and re-import with identical results (no status overwrite)', () => {
  const fixedNow = '2027-01-25T10:00:00.000Z';
  const inputRow = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '619876543210987', '2027-01',
    800, '', 26, 25, '', '',
    1.5, 40, 3, 6, '',
    25, 100, 15, '',
    20, 0, 5, 0, 6, 12, '', '', '', '',
    'Standard', '1', '1', 'Roundtrip check',
  ];

  const initialPreview = parseAndValidateBilingualPayrollSheet(
    [BILINGUAL_HEADERS_EN, inputRow],
    {
      selectedMonthId: '2027-01',
      employees: TEST_EMPLOYEES,
      payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
      nowIso: fixedNow,
    }
  );
  assert.equal(initialPreview.hasErrors, false);

  const savedRecord: PayrollRecord = {
    ...buildPayrollRecordFromParsedRow(
      initialPreview.rows[0],
      '2027-01',
      DEFAULT_PAYROLL_TAX_SETTINGS,
      fixedNow
    ),
    id: '2027-01_EMP001',
    messageStatus: 'sent',
    confirmationStatus: 'pending',
  };

  // Export to Chinese & English .xlsx workbooks
  const exportedCnWb = buildBilingualExportWorkbook('cn', '2027-01', [savedRecord], TEST_EMPLOYEES);
  const exportedEnWb = buildBilingualExportWorkbook('en', '2027-01', [savedRecord], TEST_EMPLOYEES);

  const exportedCnRows = workbookToRowsViaBinary(exportedCnWb);
  const exportedEnRows = workbookToRowsViaBinary(exportedEnWb);

  assert.deepEqual(exportedCnRows[0], BILINGUAL_HEADERS_CN);
  assert.deepEqual(exportedEnRows[0], BILINGUAL_HEADERS_EN);

  // Confirm Telegram ID exported strictly as text (no scientific notation)
  assert.equal(exportedCnRows[1][3], '619876543210987');
  assert.equal(exportedEnRows[1][3], '619876543210987');

  // Re-import exported Chinese & English workbooks
  const reimportCn = parseAndValidateBilingualPayrollSheet(exportedCnRows, {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
    nowIso: fixedNow,
  });
  const reimportEn = parseAndValidateBilingualPayrollSheet(exportedEnRows, {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
    nowIso: fixedNow,
  });

  assert.equal(reimportCn.hasErrors, false);
  assert.equal(reimportEn.hasErrors, false);
  assert.equal(reimportCn.detectedLanguage, 'cn');
  assert.equal(reimportEn.detectedLanguage, 'en');

  assert.equal(reimportCn.rows[0].totalIncome, initialPreview.rows[0].totalIncome);
  assert.equal(reimportCn.rows[0].totalDeductions, initialPreview.rows[0].totalDeductions);
  assert.equal(reimportCn.rows[0].salaryTaxAmount, initialPreview.rows[0].salaryTaxAmount);
  assert.equal(reimportCn.rows[0].socialSecurityAmount, initialPreview.rows[0].socialSecurityAmount);
  assert.equal(reimportCn.rows[0].netSalary, initialPreview.rows[0].netSalary);

  assert.equal(reimportEn.rows[0].totalIncome, initialPreview.rows[0].totalIncome);
  assert.equal(reimportEn.rows[0].totalDeductions, initialPreview.rows[0].totalDeductions);
  assert.equal(reimportEn.rows[0].netSalary, initialPreview.rows[0].netSalary);

  // System-managed statuses are never imported as 'sent' or 'confirmed'
  const reimportedRec = buildPayrollRecordFromParsedRow(
    reimportCn.rows[0],
    '2027-01',
    DEFAULT_PAYROLL_TAX_SETTINGS,
    fixedNow
  );
  assert.equal(reimportedRec.messageStatus, 'not_sent');
  assert.equal(reimportedRec.confirmationStatus, 'pending');
});

// Test 9: Telegram ID handling (long numeric ID preserved as text + conflict warning without overwriting binding)
test('Test 9: Long numeric Telegram ID preserved as text and conflict warns without overwriting binding', () => {
  const conflictRow = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '999888777666555', '2027-01',
    600, '', 26, 26, '', '',
    '', '', '', '', '',
    '', '', '', '',
    '', '', '', '', '', '', '', '', '', '',
    '', '', '', '',
  ];

  const preview = parseAndValidateBilingualPayrollSheet([BILINGUAL_HEADERS_EN, conflictRow], {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  assert.equal(preview.hasErrors, false);
  assert.equal(preview.telegramConflictCount, 1);
  assert.equal(preview.rows[0].uploadedTelegramChatId, '999888777666555');
  assert.ok(preview.rows[0].telegramConflictWarning?.includes('will NOT be overwritten'));

  const built = buildPayrollRecordFromParsedRow(preview.rows[0], '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS);
  // Existing Employee Directory Telegram binding MUST remain untouched!
  assert.equal(built.telegramChatId, '619876543210987');
});

// Test 10: Duplicate Employee ID + Payroll Month detection
test('Test 10: Duplicate Employee ID + Payroll Month is flagged and blocks import', () => {
  const row1 = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '619876543210987', '2027-01',
    600, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];
  const row2 = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '619876543210987', '2027-01',
    650, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];

  const preview = parseAndValidateBilingualPayrollSheet([BILINGUAL_HEADERS_CN, row1, row2], {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
  });

  assert.equal(preview.hasErrors, true);
  assert.equal(preview.duplicateCount, 1);
  assert.equal(preview.invalidCount, 1);
  assert.equal(preview.rows[1].isDuplicate, true);
  assert.ok(preview.rows[1].validationErrors.some((e) => e.includes('Duplicate Employee ID')));
});

// Test 11: Missing & Unmatched Employee ID validation
test('Test 11: Missing Employee ID and unmatched Employee ID are flagged and block import', () => {
  const missingIdRow = [
    '', 'Ghost User', 'Staff', '', '2027-01',
    500, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];
  const unknownIdRow = [
    'EMP999', 'Unknown User', 'Staff', '', '2027-01',
    500, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];

  const preview = parseAndValidateBilingualPayrollSheet(
    [BILINGUAL_HEADERS_EN, missingIdRow, unknownIdRow],
    {
      selectedMonthId: '2027-01',
      employees: TEST_EMPLOYEES,
    }
  );

  assert.equal(preview.hasErrors, true);
  assert.equal(preview.invalidCount, 2);
  assert.ok(preview.rows[0].validationErrors.some((e) => e.includes('Missing Employee ID')));
  assert.ok(preview.rows[1].validationErrors.some((e) => e.includes('not found in Employee Directory')));
});

// Test 12: Invalid attendance values (Expected=0, Actual>Expected, non-0.5 step, negative)
test('Test 12: Invalid attendance values are blocked with clear validation errors', () => {
  const zeroExpectedRow = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '', '2027-01',
    600, '', 0, 0, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];
  const actualExceedsRow = [
    'EMP002', 'Li Wei', 'Product Lead', '', '2027-01',
    600, '', 26, 27, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];
  const badStepRow = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '', '2027-01',
    600, '', 26, 25.3, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];

  const p1 = parseAndValidateBilingualPayrollSheet([BILINGUAL_HEADERS_EN, zeroExpectedRow], {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
  });
  const p2 = parseAndValidateBilingualPayrollSheet([BILINGUAL_HEADERS_EN, actualExceedsRow], {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
  });
  const p3 = parseAndValidateBilingualPayrollSheet([BILINGUAL_HEADERS_EN, badStepRow], {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
  });

  assert.equal(p1.hasErrors, true);
  assert.ok(p1.rows[0].validationErrors.some((e) => e.includes('Expected Attendance cannot be 0')));

  assert.equal(p2.hasErrors, true);
  assert.ok(p2.rows[0].validationErrors.some((e) => e.includes('cannot exceed Expected Attendance')));

  assert.equal(p3.hasErrors, true);
  assert.ok(p3.rows[0].validationErrors.some((e) => e.includes('0.5-day increments')));
});

// Test 13: Payroll Tax & Social Security auto-calculation without duplication
test('Test 13: CMS Salary Tax auto-calculates when blank and honors explicit 0/custom values without duplication', () => {
  // Income = $600 = 2,400,000 KHR -> progressive tax = (500k*5% + 400k*10%)/4000 = 65,000/4000 = $16.25
  const blankTaxAndSs = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '', '2027-01',
    600, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
    '', // Y: Social Security blank -> default $6.00
    '', // Z: Other Deductions
    '', // AA: Salary Tax blank -> auto $16.25
    '', '', '', '', '', '', '',
  ];

  const explicitZeroTaxAndSs = [
    'EMP002', 'Li Wei', 'Product Lead', '', '2027-01',
    600, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
    0, // Y: Social Security explicitly 0 -> no default $6 added
    '',
    0, // AA: Salary Tax explicitly 0 -> taxRemoved = true
    '', '', '', '', '', '', '',
  ];

  const preview = parseAndValidateBilingualPayrollSheet(
    [BILINGUAL_HEADERS_EN, blankTaxAndSs, explicitZeroTaxAndSs],
    {
      selectedMonthId: '2027-01',
      employees: TEST_EMPLOYEES,
      payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
    }
  );

  assert.equal(preview.hasErrors, false);
  const autoRow = preview.rows[0];
  assert.equal(autoRow.salaryTaxAmount, 16.25);
  assert.equal(autoRow.socialSecurityAmount, 6);
  assert.equal(autoRow.totalDeductions, 22.25);
  assert.equal(autoRow.netSalary, 577.75);
  // Zero duplication: exactly one salary_tax and one social_security deduction item
  assert.equal(autoRow.customDeductions?.filter((d) => d.systemType === 'salary_tax').length, 1);
  assert.equal(autoRow.customDeductions?.filter((d) => d.systemType === 'social_security').length, 1);

  const exemptRow = preview.rows[1];
  assert.equal(exemptRow.salaryTaxAmount, 0);
  assert.equal(exemptRow.socialSecurityAmount, 0);
  assert.equal(exemptRow.totalDeductions, 0);
  assert.equal(exemptRow.netSalary, 600);
  assert.equal(exemptRow.taxSnapshot?.taxRemoved, true);
  assert.equal(exemptRow.taxSnapshot?.socialSecurityRemoved, true);
});

// Test 14: Confirmed & Locked Payroll Record Protection
test('Test 14: Confirmed and locked payroll records are flagged in preview and never overwritten on merge', () => {
  const existingConfirmed: PayrollRecord = {
    id: '2027-01_EMP001',
    payrollRecordId: '2027-01_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2027-01',
    employeeName: 'Sokha Meng',
    position: 'Senior Engineer',
    telegramChatId: '619876543210987',
    netSalary: 999,
    salaryFields: { '基本工资': 999 },
    messageStatus: 'sent',
    confirmationStatus: 'confirmed',
    createdDate: '2027-01-20T00:00:00.000Z',
    updatedDate: '2027-01-20T00:00:00.000Z',
  };

  const incomingRow1 = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '619876543210987', '2027-01',
    500, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];
  const incomingRow2 = [
    'EMP002', 'Li Wei', 'Product Lead', '7788990011', '2027-01',
    700, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '',
  ];

  const preview = parseAndValidateBilingualPayrollSheet(
    [BILINGUAL_HEADERS_CN, incomingRow1, incomingRow2],
    {
      selectedMonthId: '2027-01',
      employees: TEST_EMPLOYEES,
      existingRecords: [existingConfirmed],
      payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
    }
  );

  assert.equal(preview.hasErrors, false);
  assert.equal(preview.lockedProtectedCount, 1);
  assert.equal(preview.rows[0].isLockedProtected, true);
  assert.equal(preview.rows[1].isLockedProtected, false);

  const incomingRecords = preview.rows.map((r) =>
    buildPayrollRecordFromParsedRow(r, '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS)
  ) as PayrollRecord[];

  const merged = mergeImportedPayrollRecords([existingConfirmed], incomingRecords);
  assert.deepEqual(merged.skippedLockedIds, ['2027-01_EMP001']);
  assert.equal(merged.recordsToWrite.length, 1);
  assert.equal(merged.recordsToWrite[0].employeeId, 'EMP002');
  const preserved = merged.mergedRecords.find((r) => r.employeeId === 'EMP001');
  assert.equal(preserved?.netSalary, 999);
  assert.equal(preserved?.confirmationStatus, 'confirmed');
});

// Test 15: Telegram Notification & Full Salary Details formatting preserved after bilingual import
test('Test 15: Imported bilingual payroll record renders accurate English-only Telegram messages with Payroll Month and no tax rate percentage', () => {
  const row = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '619876543210987', '2027-01',
    650, '', 26, 25.5, '', '',
    '', '', '', '', '',
    '', '', '', '',
    '', '', '', '', '', '', '', '', '', '',
    '', '', '', '',
  ];

  const preview = parseAndValidateBilingualPayrollSheet([BILINGUAL_HEADERS_CN, row], {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });
  const record = buildPayrollRecordFromParsedRow(
    preview.rows[0],
    '2027-01',
    DEFAULT_PAYROLL_TAX_SETTINGS
  ) as PayrollRecord;

  const summaryMsg = formatTelegramSalaryNotification(record);
  const detailsMsg = formatTelegramSalaryDetails(record);

  assert.ok(summaryMsg.includes('• Payroll Month: 01-2027'));
  assert.ok(detailsMsg.includes('• Payroll Month: 01-2027'));
  assert.equal(/[\u1780-\u17FF]/.test(summaryMsg), false);
  assert.equal(/[\u1780-\u17FF]/.test(detailsMsg), false);
  // Half-day attendance rendered cleanly
  assert.ok(detailsMsg.includes('25.5 / 26 days'));
  // Tax & Social Security names/amounts shown, NO percentage rate leaked to Telegram
  assert.ok(detailsMsg.includes('Social Security (NSSF)'));
  assert.ok(detailsMsg.includes('Salary Tax'));
  assert.ok(!detailsMsg.includes('10%'));
  assert.ok(!detailsMsg.includes('5%'));
});
