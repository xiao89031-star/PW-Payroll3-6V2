import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { Employee, PayrollRecord } from '../types';
import {
  buildPayrollRecordFromParsedRow,
  detectBilingualPayrollTemplate,
  extractBestPayrollSheetFromWorkbook,
  extractSheetRowsPreservingText,
  parseAndValidateBilingualPayrollSheet,
  PROFESSIONAL_HEADERS_CN,
  PROFESSIONAL_HEADERS_EN,
} from './bilingualPayrollTemplate';
import {
  buildDynamicSummaryFormulas,
  buildProfessionalExportWorkbook,
  buildProfessionalExportWorkbookBuffer,
  buildProfessionalTemplateWorkbookBuffer,
  computePayrollExportSummary,
  formatTwoLineTableHeader,
  getSummaryFormulaEndRow,
  PROFESSIONAL_FIRST_DATA_ROW,
  PROFESSIONAL_FREEZE_YSPLIT,
  PROFESSIONAL_HEADER_ROW,
  PROFESSIONAL_SUMMARY_HEADER_ROW,
  PROFESSIONAL_SUMMARY_NET_ROW,
  PROFESSIONAL_SUMMARY_START_ROW,
  PROFESSIONAL_TITLE_ROW,
  PROFESSIONAL_TITLE_TEXT,
  SHEET_NAME_EN,
  SHEET_NAME_ZH,
} from './professionalPayrollExcel';
import { DEFAULT_PAYROLL_TAX_SETTINGS, calculateSalaryTax } from './payrollTaxEngine';
import { mergeImportedPayrollRecords, PAYROLL_KEYS } from './payrollCalculator';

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
    telegramChatId: '778899001122334',
    abaAccount: '002 987 654',
    abaAccountName: 'LI WEI',
    status: 'active',
    createdDate: '2026-01-01T00:00:00.000Z',
    updatedDate: '2026-01-01T00:00:00.000Z',
  },
];

async function reloadWithExcelJS(buffer: ArrayBuffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}

function buildSampleRecords(options?: { overrideEmp2ExchangeRate?: number }): PayrollRecord[] {
  const fixedNow = '2027-01-25T10:00:00.000Z';

  // EMP001: Basic 650, Expected 26, Actual 25.5 (Earned = 637.50), OT = 1*30 + 2*5 = 40, Allowances = 20+50+10 = 80
  // Gross = 757.50 USD = 3,030,000 KHR @ 4,000 -> Progressive Tax = 32.00 USD
  // NSSF = 6.00 USD, Other Deductions = 15 (Cash Adv) + 5 (Equip) + 10 (Other) = 30.00 USD
  // Total Deductions = 68.00 USD -> Net = 689.50 USD
  const row1 = [
    'EMP001', 'Sokha Meng', 'Senior Engineer', '619876543210987', '2027-01',
    650, '', 26, 25.5, '', '',
    1, 30, 2, 5, '',
    20, 50, 10, '',
    15, 5, 0, 0, '', 10, '', '', '', '',
    '18 days/year', '1', '2', 'Batch A',
    4000,
  ];

  // EMP002: Basic 1000, Expected 26, Actual 26 (Earned = 1000), Allowances = 100 -> Gross = 1100
  // Cash Advance = 25, Attendance Deduction = 10 -> Other Deductions = 35
  // NSSF = 6, Tax calculated at 4000 (or overridden rate e.g. 4150)
  const emp2Rate = options?.overrideEmp2ExchangeRate ?? 4000;
  const row2 = [
    'EMP002', 'Li Wei', 'Product Lead', '778899001122334', '2027-01',
    1000, '', 26, 26, '', '',
    '', '', '', '', '',
    '', 100, '', '',
    25, '', 10, '', '', '', '', '', '', '',
    'Standard', '0', '0', 'Batch A',
    emp2Rate,
  ];

  const preview = parseAndValidateBilingualPayrollSheet(
    [PROFESSIONAL_HEADERS_EN, row1, row2],
    {
      selectedMonthId: '2027-01',
      employees: TEST_EMPLOYEES,
      payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
      nowIso: fixedNow,
    }
  );
  assert.equal(preview.hasErrors, false, `Unexpected errors: ${JSON.stringify(preview.rows.map((r) => r.validationErrors))}`);

  return preview.rows.map((row) => ({
    ...buildPayrollRecordFromParsedRow(row, '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS, fixedNow),
    id: `2027-01_${row.employeeId}`,
    messageStatus: 'sent' as const,
    confirmationStatus: 'pending' as const,
  }));
}

test('Download Template: generates 2 styled sheets (English Template & 中文模板) with N/A summary, green header, Freeze Panes, and zero fake records', async () => {
  const buf = await buildProfessionalTemplateWorkbookBuffer();
  const wb = await reloadWithExcelJS(buf);

  // 1. Exact 2 worksheets in order
  assert.deepEqual(
    wb.worksheets.map((ws) => ws.name),
    [SHEET_NAME_EN, SHEET_NAME_ZH]
  );

  for (const [idx, ws] of wb.worksheets.entries()) {
    const isZh = idx === 1;

    // 2. Top Title merged A1:AI1, bold large dark font
    const titleCell = ws.getCell(`A${PROFESSIONAL_TITLE_ROW}`);
    assert.equal(titleCell.value, PROFESSIONAL_TITLE_TEXT);
    assert.equal(titleCell.font?.bold, true);
    assert.ok((titleCell.font?.size ?? 0) >= 16);
    assert.ok(ws.model.merges.includes('A1:AI1'));

    // 3. NO top Payroll Month / Exchange Rate / Currency block — Row 2 starts Summary immediately
    assert.equal(PROFESSIONAL_SUMMARY_HEADER_ROW, 2);
    assert.equal(PROFESSIONAL_HEADER_ROW, 9);
    assert.equal(PROFESSIONAL_FIRST_DATA_ROW, 10);
    assert.equal(PROFESSIONAL_FREEZE_YSPLIT, 9);

    // 4. Payroll Summary (Rows 2–7, 2 columns ONLY, NO Taxable Salary, all 5 values = N/A)
    assert.equal(ws.getCell(`A${PROFESSIONAL_SUMMARY_HEADER_ROW}`).value, isZh ? '统计项目' : 'Summary Item');
    assert.equal(ws.getCell(`B${PROFESSIONAL_SUMMARY_HEADER_ROW}`).value, isZh ? '金额（USD）' : 'Amount (USD)');
    assert.equal(ws.getCell(`C${PROFESSIONAL_SUMMARY_HEADER_ROW}`).value, null);

    const expectedSummaryLabels = isZh
      ? ['税前工资总额', '工资税总额', '员工社保总额（NSSF）', '其他扣款总额', '实发工资总额']
      : [
          'Total Gross Salary',
          'Total Salary Tax',
          'Total Employee NSSF',
          'Total Other Deductions',
          'Total Net Salary',
        ];

    expectedSummaryLabels.forEach((label, offset) => {
      const r = PROFESSIONAL_SUMMARY_START_ROW + offset;
      const cellLabel = String(ws.getCell(`A${r}`).value || '');
      assert.equal(cellLabel, label);
      assert.ok(!cellLabel.toLowerCase().includes('taxable'), 'Summary must NOT contain Taxable Salary');
      assert.ok(!/payroll month|exchange rate|currency|工资月份|汇率|币种/i.test(cellLabel));
      assert.equal(ws.getCell(`B${r}`).value, 'N/A');
    });

    // Row 8 is blank spacer
    assert.equal(ws.getCell('A8').value, null);
    assert.equal(ws.getCell('B8').value, null);

    // Total Net Salary visually emphasized on Row 7
    const netSummaryCell = ws.getCell(`A${PROFESSIONAL_SUMMARY_NET_ROW}`);
    assert.equal(netSummaryCell.font?.bold, true);
    assert.equal((netSummaryCell.fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFDCFCE7');

    // 5. Green Employee Table Header on Row 9 (all 35 columns A–AI)
    const expectedHeaders = isZh ? PROFESSIONAL_HEADERS_CN : PROFESSIONAL_HEADERS_EN;
    const headerRow = ws.getRow(PROFESSIONAL_HEADER_ROW);
    for (let c = 0; c < expectedHeaders.length; c++) {
      const cell = headerRow.getCell(c + 1);
      assert.equal(cell.value, expectedHeaders[c]);
      assert.equal((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FF166534');
      assert.equal(cell.font?.color?.argb, 'FFFFFFFF');
      assert.equal(cell.font?.bold, true);
      assert.equal(cell.alignment?.wrapText, true);
      assert.equal(cell.alignment?.horizontal, 'center');
    }

    // Confirm Telegram Message Status & Confirmation Status are NOT included as editable columns
    assert.ok(!expectedHeaders.some((h) => /message status|confirmation status/i.test(h)));

    // 6. Freeze Panes locks Title + Payroll Summary + Green Table Header (ySplit = 9)
    assert.equal(ws.views.length, 1);
    assert.equal(ws.views[0].state, 'frozen');
    assert.equal(ws.views[0].ySplit, PROFESSIONAL_FREEZE_YSPLIT);

    // 7. Zero fake employee records; alternating white/grey fills, text format on Telegram ID, General format on Attendance
    const row10 = ws.getRow(PROFESSIONAL_FIRST_DATA_ROW);
    const row11 = ws.getRow(PROFESSIONAL_FIRST_DATA_ROW + 1);
    assert.equal(row10.getCell(1).value, null);
    assert.equal(row10.getCell(2).value, null);
    assert.equal(row10.getCell(4).numFmt, '@');
    assert.ok(row10.getCell(8).numFmt === undefined || row10.getCell(8).numFmt === 'General');
    assert.equal((row10.getCell(1).fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFFFFFFF');
    assert.equal((row11.getCell(1).fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFF3F4F6');
  }
});

test('Export Payroll: populates real CMS totals accurately (no double-counting, no Taxable Salary, text Telegram IDs, Freeze Panes)', async () => {
  const records = buildSampleRecords();
  const expectedSummary = computePayrollExportSummary(
    records,
    TEST_EMPLOYEES,
    DEFAULT_PAYROLL_TAX_SETTINGS
  );

  // EMP001: Gross 757.50, Tax 32.00, NSSF 6.00, OtherDed 30.00, Net 689.50
  // EMP002: Gross 1100.00 (4,400,000 KHR @ 4000 -> Tax = (500k*5% + 2.4M*10%)/4000 = 265,000/4000 = 66.25),
  //         NSSF 6.00, OtherDed 35.00, Net = 1100 - 107.25 = 992.75
  assert.equal(expectedSummary.totalGrossSalary, 1857.5);
  assert.equal(expectedSummary.totalSalaryTax, 98.25);
  assert.equal(expectedSummary.totalEmployeeNssf, 12);
  assert.equal(expectedSummary.totalOtherDeductions, 65);
  assert.equal(expectedSummary.totalNetSalary, 1682.25);
  // Accounting identity: Gross - (Tax + NSSF + OtherDed) === Net Salary
  assert.equal(
    Number(
      (
        expectedSummary.totalGrossSalary -
        (expectedSummary.totalSalaryTax +
          expectedSummary.totalEmployeeNssf +
          expectedSummary.totalOtherDeductions)
      ).toFixed(2)
    ),
    expectedSummary.totalNetSalary
  );
  assert.equal(expectedSummary.hasMixedExchangeRates, false);
  assert.equal(expectedSummary.exchangeRateDisplayEn, '1 USD = 4,000 KHR');

  const { buffer } = await buildProfessionalExportWorkbookBuffer({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    records,
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  const wb = await reloadWithExcelJS(buffer);
  assert.deepEqual(
    wb.worksheets.map((ws) => ws.name),
    [SHEET_NAME_EN, SHEET_NAME_ZH]
  );

  for (const [, ws] of wb.worksheets.entries()) {
    // Summary cells (Rows 3–7) use live SUMIF formulas with exact cached CMS results and USD format
    const expectedFormulas = buildDynamicSummaryFormulas(getSummaryFormulaEndRow(records.length));
    assert.deepEqual(ws.getCell('B3').value, {
      formula: expectedFormulas.totalGrossSalary,
      result: 1857.5,
    });
    assert.deepEqual(ws.getCell('B4').value, {
      formula: expectedFormulas.totalSalaryTax,
      result: 98.25,
    });
    assert.deepEqual(ws.getCell('B5').value, {
      formula: expectedFormulas.totalEmployeeNssf,
      result: 12,
    });
    assert.deepEqual(ws.getCell('B6').value, {
      formula: expectedFormulas.totalOtherDeductions,
      result: 65,
    });
    assert.deepEqual(ws.getCell('B7').value, {
      formula: expectedFormulas.totalNetSalary,
      result: 1682.25,
    });
    for (let r = 3; r <= 7; r++) {
      assert.equal(ws.getCell(`B${r}`).numFmt, '$#,##0.00');
    }

    // Employee rows: exact count = 2 (Rows 10 and 11, Row 12 empty)
    const r1 = ws.getRow(PROFESSIONAL_FIRST_DATA_ROW);
    const r2 = ws.getRow(PROFESSIONAL_FIRST_DATA_ROW + 1);
    const r3 = ws.getRow(PROFESSIONAL_FIRST_DATA_ROW + 2);

    assert.equal(r1.getCell(1).value, 'EMP001');
    assert.equal(r1.getCell(4).value, '619876543210987');
    assert.equal(r1.getCell(4).numFmt, '@');
    assert.equal(r1.getCell(25).value, 6); // Social Security (saved CMS value, NOT a formula)
    assert.equal(r1.getCell(27).value, 32); // Salary Tax (saved CMS value, NOT a formula)
    assert.equal(r1.getCell(35).value, 4000); // Exchange Rate (KHR)

    assert.equal(r2.getCell(1).value, 'EMP002');
    assert.equal(r2.getCell(4).value, '778899001122334');
    assert.equal(r2.getCell(25).value, 6);
    assert.equal(r2.getCell(27).value, 66.25);
    assert.equal(r2.getCell(35).value, 4000);

    // No fake extra rows
    assert.equal(r3.getCell(1).value, null);

    // Alternating row styling
    assert.equal((r1.getCell(1).fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFFFFFFF');
    assert.equal((r2.getCell(1).fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFF3F4F6');

    // Freeze Panes verified
    assert.equal(ws.views[0].state, 'frozen');
    assert.equal(ws.views[0].ySplit, PROFESSIONAL_FREEZE_YSPLIT);
  }
});

test('Export Payroll with mixed individual Exchange Rate overrides discloses individual rates and preserves each employee rate', async () => {
  const records = buildSampleRecords({ overrideEmp2ExchangeRate: 4150 });
  const emp2TaxCheck = calculateSalaryTax(1100, {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: 4150,
  });

  const { buffer, summary } = await buildProfessionalExportWorkbookBuffer({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    records,
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  assert.equal(summary.hasMixedExchangeRates, true);
  assert.deepEqual(summary.distinctExchangeRates, [4000, 4150]);
  assert.ok(summary.exchangeRateDisplayEn.includes('Individual employee rates apply'));
  assert.ok(summary.exchangeRateDisplayZh.includes('适用员工个人汇率'));
  assert.equal(summary.totalSalaryTax, Number((32 + emp2TaxCheck.taxUsd).toFixed(2)));

  const wb = await reloadWithExcelJS(buffer);
  const wsEn = wb.getWorksheet(SHEET_NAME_EN)!;
  const wsZh = wb.getWorksheet(SHEET_NAME_ZH)!;

  // Per-employee Exchange Rate preserved in Col AI (index 35) without extra top info block
  assert.equal(wsEn.getRow(PROFESSIONAL_FIRST_DATA_ROW).getCell(35).value, 4000);
  assert.equal(wsEn.getRow(PROFESSIONAL_FIRST_DATA_ROW + 1).getCell(35).value, 4150);
  assert.equal(wsZh.getRow(PROFESSIONAL_FIRST_DATA_ROW).getCell(35).value, 4000);
  assert.equal(wsZh.getRow(PROFESSIONAL_FIRST_DATA_ROW + 1).getCell(35).value, 4150);
});

test('Import Compatibility (Round-Trip): both English Template and 中文模板 re-import identically via SheetJS and preserve Exchange Rate Override, Telegram IDs, and locked protection', async () => {
  const fixedNow = '2027-01-25T10:00:00.000Z';
  const originalRecords = buildSampleRecords({ overrideEmp2ExchangeRate: 4150 });

  const { buffer } = await buildProfessionalExportWorkbookBuffer({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    records: originalRecords,
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  // Read back through SheetJS (exact same path used by ExcelUploadModal.tsx)
  const xlsxWb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
  assert.deepEqual(xlsxWb.SheetNames, [SHEET_NAME_EN, SHEET_NAME_ZH]);

  // 1. Auto-selected sheet reads once cleanly without duplicating records
  const best = extractBestPayrollSheetFromWorkbook(xlsxWb);
  assert.equal(best.sheetName, SHEET_NAME_EN);

  const enRows = extractSheetRowsPreservingText(xlsxWb.Sheets[SHEET_NAME_EN]);
  const zhRows = extractSheetRowsPreservingText(xlsxWb.Sheets[SHEET_NAME_ZH]);

  const detEn = detectBilingualPayrollTemplate(enRows);
  const detZh = detectBilingualPayrollTemplate(zhRows);
  assert.equal(detEn.exactMatch, true);
  assert.equal(detEn.detectedLanguage, 'en');
  assert.equal(detEn.headerRowIndex, PROFESSIONAL_HEADER_ROW - 1);
  assert.equal(detZh.exactMatch, true);
  assert.equal(detZh.detectedLanguage, 'cn');
  assert.equal(detZh.headerRowIndex, PROFESSIONAL_HEADER_ROW - 1);

  const parsedEn = parseAndValidateBilingualPayrollSheet(enRows, {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
    nowIso: fixedNow,
  });
  const parsedZh = parseAndValidateBilingualPayrollSheet(zhRows, {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
    nowIso: fixedNow,
  });

  assert.equal(parsedEn.hasErrors, false);
  assert.equal(parsedZh.hasErrors, false);
  assert.equal(parsedEn.totalRows, 2);
  assert.equal(parsedZh.totalRows, 2);

  // Confirm identical canonical PayrollRecord output across EN & ZH sheets
  const builtEn = parsedEn.rows.map((r) =>
    buildPayrollRecordFromParsedRow(r, '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS, fixedNow)
  );
  const builtZh = parsedZh.rows.map((r) =>
    buildPayrollRecordFromParsedRow(r, '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS, fixedNow)
  );
  assert.deepEqual(builtEn, builtZh);

  // Confirm individual Exchange Rate Override (4150) & Telegram ID text preserved accurately
  assert.equal(builtEn[0].taxSnapshot?.exchangeRateKhr, 4000);
  assert.equal(builtEn[1].taxSnapshot?.exchangeRateKhr, 4150);
  assert.equal(builtEn[0].telegramChatId, '619876543210987');
  assert.equal(builtEn[1].telegramChatId, '778899001122334');
  assert.equal(builtEn[0].netSalary, originalRecords[0].netSalary);
  assert.equal(builtEn[1].netSalary, originalRecords[1].netSalary);

  // Confirm locked/confirmed records remain protected on merge
  const lockedExisting: PayrollRecord = {
    ...originalRecords[0],
    confirmationStatus: 'confirmed',
    netSalary: 999.99,
  };
  const merged = mergeImportedPayrollRecords([lockedExisting], builtEn as PayrollRecord[]);
  assert.deepEqual(merged.skippedLockedIds, ['2027-01_EMP001']);
  assert.equal(merged.recordsToWrite.length, 1);
  assert.equal(merged.recordsToWrite[0].employeeId, 'EMP002');
});

test('Import Compatibility (Blank Template filled ONLY in 中文模板): extractBestPayrollSheetFromWorkbook auto-selects 中文模板', async () => {
  const templateBuf = await buildProfessionalTemplateWorkbookBuffer({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    exchangeRateKhr: 4000,
    prefillBlankRows: 5,
  });

  // Simulate Admin filling ONLY the second sheet (中文模板) and leaving English Template blank
  const wb = await reloadWithExcelJS(templateBuf);
  const wsZh = wb.getWorksheet(SHEET_NAME_ZH)!;
  const r = wsZh.getRow(PROFESSIONAL_FIRST_DATA_ROW);
  r.getCell(1).value = 'EMP001';
  r.getCell(2).value = 'Sokha Meng';
  r.getCell(3).value = 'Senior Engineer';
  r.getCell(4).value = '619876543210987';
  r.getCell(5).value = '2027-01';
  r.getCell(6).value = 600;
  r.getCell(8).value = 26;
  r.getCell(9).value = 26;
  r.getCell(35).value = 4100;

  const filledBuf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  const xlsxWb = XLSX.read(new Uint8Array(filledBuf), { type: 'array' });

  const best = extractBestPayrollSheetFromWorkbook(xlsxWb);
  assert.equal(best.sheetName, SHEET_NAME_ZH);

  const preview = parseAndValidateBilingualPayrollSheet(best.rows, {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  assert.equal(preview.hasErrors, false);
  assert.equal(preview.detectedLanguage, 'cn');
  assert.equal(preview.totalRows, 1);
  assert.equal(preview.rows[0].employeeId, 'EMP001');
  assert.equal(preview.rows[0].taxSnapshot?.exchangeRateKhr, 4100);
});

test('Regression: Export & Re-Import of saved CMS record with $0 NSSF/Tax (no taxSnapshot) preserves exact Net Salary without auto-adding $6 NSSF', async () => {
  const legacyNoNssfRecord: PayrollRecord = {
    id: '2027-01_EMP002',
    payrollRecordId: '2027-01_EMP002',
    employeeId: 'EMP002',
    payrollMonth: '2027-01',
    employeeName: 'Li Wei',
    position: 'Product Lead',
    telegramChatId: '778899001122334',
    netSalary: 1440,
    salaryFields: {
      [PAYROLL_KEYS.NAME]: 'Li Wei',
      [PAYROLL_KEYS.POSITION]: 'Product Lead',
      [PAYROLL_KEYS.BASIC_SALARY]: 1492.31,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
      [PAYROLL_KEYS.SALARY_TAX]: 42.31,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: 10,
    },
    customAllowances: [],
    customDeductions: [],
    overtimeRecords: [],
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2027-01-25T00:00:00.000Z',
    updatedDate: '2027-01-25T00:00:00.000Z',
  };

  const { buffer, summary } = await buildProfessionalExportWorkbookBuffer({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    records: [legacyNoNssfRecord],
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  assert.equal(summary.totalEmployeeNssf, 0);
  assert.equal(summary.totalSalaryTax, 42.31);
  assert.equal(summary.totalOtherDeductions, 10);
  assert.equal(summary.totalNetSalary, 1440);

  const xlsxWb = XLSX.read(new Uint8Array(buffer), { type: 'array' });
  const best = extractBestPayrollSheetFromWorkbook(xlsxWb);
  const reimported = parseAndValidateBilingualPayrollSheet(best.rows, {
    selectedMonthId: '2027-01',
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  assert.equal(reimported.hasErrors, false);
  assert.equal(reimported.rows[0].socialSecurityAmount, 0);
  assert.equal(reimported.rows[0].salaryTaxAmount, 42.31);
  assert.equal(reimported.rows[0].netSalary, 1440);
});

/**
 * Evaluates Excel ROUND(SUMIF(...) [+ SUMIF(...)], 2) summary formulas directly
 * against a live ExcelJS worksheet, matching Excel's exact SUMIF("<>"...) semantics:
 * - Includes any row where criteria cell is non-empty (text or number, ignoring blank/empty string)
 * - Sums numeric values (or formula results) from the target column range, ignoring blanks/text
 */
function colLetterToNumber(col: string): number {
  let num = 0;
  for (const ch of col.toUpperCase()) {
    num = num * 26 + (ch.charCodeAt(0) - 64);
  }
  return num;
}

function readCellRawValue(cell: ExcelJS.Cell): unknown {
  const val = cell.value;
  if (val && typeof val === 'object' && 'formula' in val) {
    return (val as ExcelJS.CellFormulaValue).result;
  }
  return val;
}

function evaluateSummaryFormulaOnWorksheet(ws: ExcelJS.Worksheet, cellAddr: string): number {
  const cellVal = ws.getCell(cellAddr).value;
  assert.ok(
    cellVal && typeof cellVal === 'object' && 'formula' in cellVal,
    `Expected ${cellAddr} to contain an Excel formula, found: ${JSON.stringify(cellVal)}`
  );
  const formula = (cellVal as ExcelJS.CellFormulaValue).formula.trim();

  const roundMatch = formula.match(/^ROUND\((.+),2\)$/);
  assert.ok(roundMatch, `Unexpected summary formula format in ${cellAddr}: ${formula}`);
  const sumParts = roundMatch[1].split('+').map((p) => p.trim());

  let total = 0;
  for (const part of sumParts) {
    const m = part.match(
      /^SUMIF\(\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+),"<>",\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+)\)$/
    );
    assert.ok(m, `Unexpected SUMIF term in ${cellAddr}: ${part}`);
    const [, critColStart, critRowStartStr, critColEnd, critRowEndStr, sumColStart, sumRowStartStr, sumColEnd, sumRowEndStr] = m;
    assert.equal(critColStart, critColEnd);
    assert.equal(sumColStart, sumColEnd);
    assert.equal(critRowStartStr, sumRowStartStr);
    assert.equal(critRowEndStr, sumRowEndStr);

    const critCol = colLetterToNumber(critColStart);
    const sumCol = colLetterToNumber(sumColStart);
    const startRow = Number(critRowStartStr);
    const endRow = Number(critRowEndStr);

    // Ensure Summary rows (Rows 1–9) are NEVER inside the formula range
    assert.ok(startRow >= PROFESSIONAL_FIRST_DATA_ROW, `Formula ${cellAddr} must not include Summary rows`);

    for (let r = startRow; r <= endRow; r++) {
      const row = ws.findRow(r);
      if (!row) continue;
      const critVal = readCellRawValue(row.getCell(critCol));
      const isNonEmpty =
        critVal !== null &&
        critVal !== undefined &&
        !(typeof critVal === 'string' && critVal === '');
      if (!isNonEmpty) continue;

      const sumVal = readCellRawValue(row.getCell(sumCol));
      if (typeof sumVal === 'number' && Number.isFinite(sumVal)) {
        total += sumVal;
      }
    }
  }

  return Math.round((total + Number.EPSILON) * 100) / 100;
}

function buildFiveEmployeeRecords(): { employees: Employee[]; records: PayrollRecord[] } {
  const fixedNow = '2027-01-25T10:00:00.000Z';
  const employees: Employee[] = [
    {
      id: 'emp-5-1', employeeId: '23535', employeeName: 'YILI', position: 'Admin',
      department: 'Admin', telegramUsername: '@yili', telegramChatId: '5301336999',
      abaAccount: '001', abaAccountName: 'YILI', status: 'active', createdDate: fixedNow, updatedDate: fixedNow,
    },
    {
      id: 'emp-5-2', employeeId: '54646', employeeName: 'RARA', position: 'MKT',
      department: 'MKT', telegramUsername: '@rara', telegramChatId: '633957537',
      abaAccount: '002', abaAccountName: 'RARA', status: 'active', createdDate: fixedNow, updatedDate: fixedNow,
    },
    {
      id: 'emp-5-3', employeeId: 'EMP001', employeeName: 'Sokha Meng', position: 'Senior Engineer',
      department: 'Engineering', telegramUsername: '@sokha', telegramChatId: '542109876',
      abaAccount: '003', abaAccountName: 'SOKHA', status: 'active', createdDate: fixedNow, updatedDate: fixedNow,
    },
    {
      id: 'emp-5-4', employeeId: 'EMP002', employeeName: 'Li Wei', position: 'Product Designer',
      department: 'Product', telegramUsername: '@liwei', telegramChatId: '681245789',
      abaAccount: '004', abaAccountName: 'LI WEI', status: 'active', createdDate: fixedNow, updatedDate: fixedNow,
    },
    {
      id: 'emp-5-5', employeeId: 'EMP003', employeeName: 'Channary Touch', position: 'Senior Accountant',
      department: 'Finance', telegramUsername: '@channary', telegramChatId: '772391045',
      abaAccount: '005', abaAccountName: 'CHANNARY', status: 'active', createdDate: fixedNow, updatedDate: fixedNow,
    },
  ];

  const sheetRows: unknown[][] = [
    PROFESSIONAL_HEADERS_EN,
    ['23535', 'YILI', 'Admin', '5301336999', '2027-01', 100, '', 26, 26, '', '', '', '', '', '', '', '', '', '', '', 5, '', '', '', 6, '', '', '', '', '', '', '', '', '', 4000],
    ['54646', 'RARA', 'MKT', '633957537', '2027-01', 500, '', 26, 26, '', '', 1, 20, '', '', '', '', 30, '', '', 10, 5, '', '', 6, '', '', '', '', '', '', '', '', '', 4000],
    ['EMP001', 'Sokha Meng', 'Senior Engineer', '542109876', '2027-01', 800, '', 26, 26, '', '', '', '', 4, 10, '', 20, 50, '', '', '', '', 8, '', 6, 10, '', '', '', '', '', '', '', '', 4000],
    ['EMP002', 'Li Wei', 'Product Designer', '681245789', '2027-01', 1200, '', 26, 25, '', '', '', '', '', '', '', '', '', 25, '', '', '', '', 15, 6, '', '', '', '', '', '', '', '', '', 4000],
    ['EMP003', 'Channary Touch', 'Senior Accountant', '772391045', '2027-01', 1600, '', 26, 26, '', '', '', '', '', '', '', 50, 100, '', '', 20, '', '', '', 6, 5, '', '', '', '', '', '', '', '', 4000],
  ];

  const preview = parseAndValidateBilingualPayrollSheet(sheetRows, {
    selectedMonthId: '2027-01',
    employees,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
    nowIso: fixedNow,
  });
  assert.equal(preview.hasErrors, false, `Unexpected preview errors: ${JSON.stringify(preview.rows.map((r) => r.validationErrors))}`);

  const records: PayrollRecord[] = preview.rows.map((row) => ({
    ...buildPayrollRecordFromParsedRow(row, '2027-01', DEFAULT_PAYROLL_TAX_SETTINGS, fixedNow),
    id: `2027-01_${row.employeeId}`,
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
  }));

  return { employees, records };
}

test('Export Payroll Dynamic Summary (Tests A–E): Original Export, Delete 4 Employees, Edit Net Salary, Add Employee, Delete All Employees', async () => {
  const { employees, records } = buildFiveEmployeeRecords();
  assert.equal(records.length, 5);

  const { workbook: builtWb, summary: expectedFiveSummary } = await buildProfessionalExportWorkbook({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    records,
    employees,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });
  assert.equal(builtWb.calcProperties.fullCalcOnLoad, true);

  const buffer = (await builtWb.xlsx.writeBuffer()) as ArrayBuffer;
  const wb = await reloadWithExcelJS(buffer);

  for (const ws of wb.worksheets) {
    // ---------------------------------------------------------------------
    // TEST A: Original Export (5 employees)
    // ---------------------------------------------------------------------
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B3'), expectedFiveSummary.totalGrossSalary);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B4'), expectedFiveSummary.totalSalaryTax);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B5'), expectedFiveSummary.totalEmployeeNssf);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B6'), expectedFiveSummary.totalOtherDeductions);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B7'), expectedFiveSummary.totalNetSalary);
    // Verify accounting identity (zero double-counting of Tax or NSSF under Other Deductions)
    const grossA = evaluateSummaryFormulaOnWorksheet(ws, 'B3');
    const taxA = evaluateSummaryFormulaOnWorksheet(ws, 'B4');
    const nssfA = evaluateSummaryFormulaOnWorksheet(ws, 'B5');
    const otherA = evaluateSummaryFormulaOnWorksheet(ws, 'B6');
    const netA = evaluateSummaryFormulaOnWorksheet(ws, 'B7');
    assert.equal(Number((grossA - (taxA + nssfA + otherA)).toFixed(2)), netA);
    assert.equal(otherA, 78); // 5 + (10+5) + (8+10) + 15 + (20+5) = 78

    // ---------------------------------------------------------------------
    // TEST B: Delete 4 Employees (keep only Row 10: 23535 YILI)
    // Also verify stray numbers in a blank row (empty Col A) are ignored!
    // ---------------------------------------------------------------------
    for (let r = PROFESSIONAL_FIRST_DATA_ROW + 1; r <= PROFESSIONAL_FIRST_DATA_ROW + 4; r++) {
      const row = ws.getRow(r);
      for (let c = 1; c <= 35; c++) {
        row.getCell(c).value = null;
      }
    }
    // Add stray numbers in blank row 20 (with empty Col A) -> must NOT be counted
    ws.getRow(20).getCell(29).value = 9999; // Col AC
    ws.getRow(20).getCell(30).value = 9999; // Col AD

    const expectedOneSummary = computePayrollExportSummary(
      [records[0]],
      employees,
      DEFAULT_PAYROLL_TAX_SETTINGS
    );
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B3'), expectedOneSummary.totalGrossSalary);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B4'), expectedOneSummary.totalSalaryTax);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B5'), expectedOneSummary.totalEmployeeNssf);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B6'), expectedOneSummary.totalOtherDeductions);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B7'), expectedOneSummary.totalNetSalary);
    // YILI exact values: Gross $100.00, Tax $0.00, NSSF $6.00, Other Ded $5.00, Net $89.00
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B3'), 100);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B4'), 0);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B5'), 6);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B6'), 5);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B7'), 89);

    // Clear stray row 20
    ws.getRow(20).getCell(29).value = null;
    ws.getRow(20).getCell(30).value = null;

    // ---------------------------------------------------------------------
    // TEST C: Edit Salary (change remaining employee's Net Salary directly)
    // ---------------------------------------------------------------------
    ws.getRow(PROFESSIONAL_FIRST_DATA_ROW).getCell(30).value = 250.75; // Col AD (Net Salary)
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B7'), 250.75);

    // Restore YILI Net Salary back to 89 before Test D
    ws.getRow(PROFESSIONAL_FIRST_DATA_ROW).getCell(30).value = 89;

    // ---------------------------------------------------------------------
    // TEST D: Add Employee (add new row with valid numeric/string ID & payroll values)
    // ---------------------------------------------------------------------
    const newRow = ws.getRow(PROFESSIONAL_FIRST_DATA_ROW + 5); // Row 15 (below original 5-row range!)
    newRow.getCell(1).value = 99001; // Numeric Employee ID entered manually in Excel
    newRow.getCell(21).value = 12.5; // Col U: Cash Advance Deduction
    newRow.getCell(25).value = 6; // Col Y: Social Security (NSSF)
    newRow.getCell(26).value = 7.5; // Col Z: Other Deductions
    newRow.getCell(27).value = 40; // Col AA: Salary Tax
    newRow.getCell(29).value = 1000; // Col AC: Gross Salary (Total Income)
    newRow.getCell(30).value = 934; // Col AD: Net Salary

    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B3'), 1100); // 100 + 1000
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B4'), 40); // 0 + 40
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B5'), 12); // 6 + 6
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B6'), 25); // 5 + (12.5 + 7.5)
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B7'), 1023); // 89 + 934

    // ---------------------------------------------------------------------
    // TEST E: Delete All Employees -> Summary displays $0.00
    // ---------------------------------------------------------------------
    for (const r of [PROFESSIONAL_FIRST_DATA_ROW, PROFESSIONAL_FIRST_DATA_ROW + 5]) {
      const row = ws.getRow(r);
      for (let c = 1; c <= 35; c++) {
        row.getCell(c).value = null;
      }
    }

    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B3'), 0);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B4'), 0);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B5'), 0);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B6'), 0);
    assert.equal(evaluateSummaryFormulaOnWorksheet(ws, 'B7'), 0);
    for (let r = 3; r <= 7; r++) {
      assert.equal(ws.getCell(`B${r}`).numFmt, '$#,##0.00');
    }
  }

  // Also confirm zero-record export still emits dynamic formulas evaluating to $0.00
  const { buffer: emptyBuf } = await buildProfessionalExportWorkbookBuffer({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    records: [],
    employees,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });
  const emptyWb = await reloadWithExcelJS(emptyBuf);
  for (const ws of emptyWb.worksheets) {
    for (let r = 3; r <= 7; r++) {
      assert.equal(evaluateSummaryFormulaOnWorksheet(ws, `B${r}`), 0);
      assert.equal(ws.getCell(`B${r}`).numFmt, '$#,##0.00');
    }
  }
});

test('Export Payroll Table Header Formatting (Test F): All parenthetical headers wrap onto line 2 with dark green styling, readable widths, and zero clipping', async () => {
  const records = buildSampleRecords();
  const { buffer } = await buildProfessionalExportWorkbookBuffer({
    monthId: '2027-01',
    monthTitle: 'January 2027',
    records,
    employees: TEST_EMPLOYEES,
    payrollTaxSettings: DEFAULT_PAYROLL_TAX_SETTINGS,
  });

  const wb = await reloadWithExcelJS(buffer);

  // Explicit verification of prompt examples on English Template
  const wsEn = wb.getWorksheet(SHEET_NAME_EN)!;
  const headerRowEn = wsEn.getRow(PROFESSIONAL_HEADER_ROW);
  assert.equal(headerRowEn.getCell(1).value, 'Employee ID');
  assert.equal(headerRowEn.getCell(2).value, 'Employee Name');
  assert.equal(headerRowEn.getCell(3).value, 'Position');
  assert.equal(headerRowEn.getCell(4).value, 'Telegram ID\n(Chat ID)');
  assert.equal(headerRowEn.getCell(5).value, 'Payroll Month\n(YYYY-MM)');
  assert.equal(headerRowEn.getCell(6).value, 'Basic Salary\n(USD)');
  assert.equal(headerRowEn.getCell(7).value, 'Daily Wage\n(USD)');
  assert.equal(headerRowEn.getCell(8).value, 'Expected Attendance\n(Days)');
  assert.equal(headerRowEn.getCell(9).value, 'Actual Attendance\n(Days)');
  assert.equal(headerRowEn.getCell(27).value, 'Salary Tax\n(USD) - CMS Calculated');
  assert.equal(headerRowEn.getCell(35).value, 'Exchange Rate\n(KHR)');

  // Verify ALL 35 headers on BOTH English Template and 中文模板
  for (const [sheetIdx, ws] of wb.worksheets.entries()) {
    const isZh = sheetIdx === 1;
    const rawHeaders = isZh ? PROFESSIONAL_HEADERS_CN : PROFESSIONAL_HEADERS_EN;
    const headerRow = ws.getRow(PROFESSIONAL_HEADER_ROW);

    // Sufficient height so both lines render cleanly with zero clipping
    assert.ok((headerRow.height ?? 0) >= 38, `Header row height should be >= 38, got ${headerRow.height}`);

    rawHeaders.forEach((rawHeader, idx) => {
      const colNum = idx + 1;
      const cell = headerRow.getCell(colNum);
      const expectedFormatted = formatTwoLineTableHeader(rawHeader);
      assert.equal(cell.value, expectedFormatted);

      // Every header containing parentheses MUST place the opening parenthesis on line 2
      if (/[（(]/.test(rawHeader)) {
        const lines = String(cell.value).split('\n');
        assert.equal(lines.length, 2, `Expected 2 lines for header "${rawHeader}", got: ${JSON.stringify(cell.value)}`);
        assert.ok(/^[（(]/.test(lines[1]), `Expected line 2 to start with parenthesis for "${rawHeader}", got "${lines[1]}"`);
      } else {
        assert.ok(!String(cell.value).includes('\n'), `Header without parentheses should stay single-line: "${rawHeader}"`);
      }

      // Preserve dark green background, white bold centered wrapped text, and borders
      assert.equal((cell.fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FF166534');
      assert.equal(cell.font?.color?.argb, 'FFFFFFFF');
      assert.equal(cell.font?.bold, true);
      assert.equal(cell.alignment?.horizontal, 'center');
      assert.equal(cell.alignment?.vertical, 'middle');
      assert.equal(cell.alignment?.wrapText, true);
      assert.equal(cell.border?.top?.style, 'thin');
      assert.equal(cell.border?.bottom?.style, 'thin');
      assert.equal(cell.border?.left?.style, 'thin');
      assert.equal(cell.border?.right?.style, 'thin');

      // Ensure column width is wide enough for the longest header line (zero horizontal clipping)
      const colWidth = ws.getColumn(colNum).width ?? 0;
      const longestLineLen = Math.max(...expectedFormatted.split('\n').map((l) => l.length));
      assert.ok(
        colWidth >= longestLineLen,
        `Column ${colNum} ("${expectedFormatted.replace(/\n/g, ' / ')}") width ${colWidth} is too narrow for line length ${longestLineLen}`
      );
    });
  }
});
