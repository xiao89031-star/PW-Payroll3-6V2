import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  parseSalaryNumber,
  detectHeaderRow,
  detectPayrollFileFormat,
  parseCSVToRows,
  validateAndParsePayrollSheet,
  parseSalaryRows,
  escapeCSVCell,
  generatePayrollCSVString,
  getTelegramBindingStatus,
  STANDARD_SALARY_COLUMNS,
  generateSampleSalaryRows,
} from './excelParser';
import { Employee } from '../types';

test('parseSalaryNumber preserves decimals, strings with currency signs, and explicit 0', () => {
  assert.equal(parseSalaryNumber(1250.5), 1250.5);
  assert.equal(parseSalaryNumber('1250.75'), 1250.75);
  assert.equal(parseSalaryNumber('$1,250.50'), 1250.5);
  assert.equal(parseSalaryNumber(0), 0);
  assert.equal(parseSalaryNumber('0'), 0);
  assert.equal(parseSalaryNumber('0.00'), 0);
  assert.equal(parseSalaryNumber('$0.00'), 0);
  assert.equal(parseSalaryNumber(''), null);
  assert.equal(parseSalaryNumber('   '), null);
  assert.equal(parseSalaryNumber(null), null);
  assert.equal(parseSalaryNumber(undefined), null);
});

test('getTelegramBindingStatus correctly categorizes private user, group, invalid, and empty Chat IDs', () => {
  // Valid numeric private user Telegram Chat IDs (positive integers)
  assert.equal(getTelegramBindingStatus('542109876'), 'registered');
  assert.equal(getTelegramBindingStatus('12345678901'), 'registered');
  assert.equal(getTelegramBindingStatus(' 987654321 '), 'registered');

  // Empty or missing
  assert.equal(getTelegramBindingStatus(''), 'not_registered');
  assert.equal(getTelegramBindingStatus(null), 'not_registered');
  assert.equal(getTelegramBindingStatus(undefined), 'not_registered');
  assert.equal(getTelegramBindingStatus('   '), 'not_registered');

  // Invalid: group chats (negative numbers), alphabetic usernames, or invalid characters
  assert.equal(getTelegramBindingStatus('-1001234567890'), 'invalid_chat_id'); // Group chat
  assert.equal(getTelegramBindingStatus('@sokha_dev'), 'invalid_chat_id'); // Username entered instead of Chat ID
  assert.equal(getTelegramBindingStatus('abc12345'), 'invalid_chat_id');
  assert.equal(getTelegramBindingStatus('123'), 'invalid_chat_id'); // Too short to be real Telegram user ID
});

test('detectHeaderRow accurately finds the header row among banner rows', () => {
  const sheetRows = [
    ['COMPANY PAYROLL REPORT FOR NOVEMBER 2026'],
    ['CONFIDENTIAL - HR INTERNAL USE ONLY'],
    ['', '姓名', '证件号', '岗位', '基本工资', 'Telegram Username', 'Employee ID'],
    ['', 'Sokha Meng (សុខា)', 'KHM-001', 'Developer', 1500, '@sokha_dev', 'EMP001'],
  ];

  const headerIdx = detectHeaderRow(sheetRows);
  assert.equal(headerIdx, 2);
});

test('parseSalaryRows validates against employees, extracts AE (Employee ID), AD (Telegram Username) and preserves B-AC fields', () => {
  const mockEmployees: Employee[] = [
    {
      id: 'doc1',
      employeeId: 'EMP001',
      employeeName: 'Sokha Meng (សុខា)',
      department: 'Engineering',
      position: 'Senior Developer',
      telegramUsername: '@sokha_old',
      telegramChatId: '542109876', // Valid numeric Chat ID
      abaAccount: '001 234 567',
      abaAccountName: 'SOKHA MENG',
      status: 'active',
      createdDate: '2026-11-01',
      updatedDate: '2026-11-01',
    },
    {
      id: 'doc2',
      employeeId: 'EMP002',
      employeeName: 'Li Wei (李伟)',
      department: 'Product',
      position: 'Product Lead',
      telegramUsername: '',
      telegramChatId: '', // Unregistered
      abaAccount: '002 987 654',
      abaAccountName: 'LI WEI',
      status: 'active',
      createdDate: '2026-11-01',
      updatedDate: '2026-11-01',
    },
    {
      id: 'doc3',
      employeeId: 'EMP003',
      employeeName: 'Touch Channary',
      department: 'Finance',
      position: 'Accountant',
      telegramUsername: '@channary',
      telegramChatId: '-100999888', // Invalid group chat ID
      abaAccount: '003 456 789',
      abaAccountName: 'TOUCH CHANNARY',
      status: 'active',
      createdDate: '2026-11-01',
      updatedDate: '2026-11-01',
    },
  ];

  // Build standard sample sheet using generateSampleSalaryRows
  const sampleRows = generateSampleSalaryRows();
  // Append third employee with invalid chat ID
  const row3 = new Array(31).fill('');
  row3[1] = 'Touch Channary';
  row3[28] = 1800.0; // AC Net Salary
  row3[29] = '@channary'; // AD Telegram Username
  row3[30] = 'EMP003'; // AE Employee ID
  sampleRows.push(row3);

  const results = parseSalaryRows(sampleRows, 0, mockEmployees);
  assert.equal(results.length, 3);

  // Row 1: EMP001 matched
  assert.equal(results[0].employeeId, 'EMP001');
  assert.equal(results[0].isValid, true);
  assert.equal(results[0].telegramUsername, '@sokha_dev'); // Pulled from Column AD
  assert.equal(results[0].matchedEmployee?.telegramChatId, '542109876'); // Pulled from Employee Directory
  assert.equal(results[0].telegramBindingStatus, 'registered');
  assert.equal(results[0].netSalary, 2450.5);
  assert.equal(results[0].fields['基本工资'], 2200);
  assert.equal(results[0].fields['节假日薪资'], 0); // Explicit zero preserved

  // Row 2: EMP002 matched, missing Chat ID
  assert.equal(results[1].employeeId, 'EMP002');
  assert.equal(results[1].isValid, true);
  assert.equal(results[1].telegramBindingStatus, 'not_registered');

  // Row 3: EMP003 matched, invalid group Chat ID
  assert.equal(results[2].employeeId, 'EMP003');
  assert.equal(results[2].isValid, true);
  assert.equal(results[2].telegramBindingStatus, 'invalid_chat_id');
});

test('generatePayrollCSVString produces standard RFC 4180 CSV with preserved columns and Unicode', () => {
  const mockRecords = [
    {
      payrollRecordId: '2026-11_EMP001',
      employeeId: 'EMP001',
      payrollMonth: '2026-11',
      employeeName: 'Sokha Meng (សុខា)',
      position: 'Engineering, R&D',
      department: 'Engineering, R&D',
      telegramUsername: '@sokha_dev',
      telegramChatId: '542109876',
      telegramBindingStatus: 'registered' as const,
      netSalary: 2150.5,
      salaryFields: {
        '基本工资': 2000,
        '业绩奖励': 150.5,
        '备注': 'Good "performance", on-time',
      },
      messageStatus: 'sent' as const,
      confirmationStatus: 'confirmed' as const,
      createdDate: '2026-11-01',
      updatedDate: '2026-11-01',
    },
  ];

  const csv = generatePayrollCSVString(mockRecords);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2);

  // Headers line check
  assert.match(lines[0], /Employee ID,Employee Name,Position,Telegram Username,Telegram Chat ID,Telegram Binding Status,Net Salary \(USD\),Message Status,Confirmation Status/);
  assert.match(lines[0], /基本工资/);
  assert.match(lines[0], /备注/);

  // Row line check
  assert.match(lines[1], /EMP001/);
  assert.match(lines[1], /Sokha Meng \(សុខា\)/);
  assert.match(lines[1], /"Engineering, R&D"/); // Comma escaped
  assert.match(lines[1], /@sokha_dev/);
  assert.match(lines[1], /542109876/);
  assert.match(lines[1], /registered/);
  assert.match(lines[1], /2150.50/);
  assert.match(lines[1], /sent/);
  assert.match(lines[1], /confirmed/);
  assert.match(lines[1], /"Good ""performance"", on-time"/); // Quotes & comma escaped
});

test('parseSalaryRows does not fabricate missing deduction columns and distinguishes empty cells from explicit 0', () => {
  const mockEmployees: Employee[] = [
    {
      id: 'emp1',
      employeeId: 'EMP001',
      employeeName: 'Sokha Meng',
      department: 'Engineering',
      position: 'Developer',
      telegramUsername: '@sokha',
      telegramChatId: '542109876',
      abaAccount: '001122',
      abaAccountName: 'SOKHA MENG',
      status: 'active',
      createdDate: '2026-11-01',
      updatedDate: '2026-11-01',
    },
  ];

  // Case 1: Minimal template without any deduction columns
  const minimalRows = [
    ['', 'Employee Name', 'Position', 'Basic Salary', 'Employee ID'],
    ['', 'Sokha Meng', 'Developer', 1000, 'EMP001'],
  ];
  const parsedMinimal = parseSalaryRows(minimalRows, 0, mockEmployees);
  assert.equal(parsedMinimal.length, 1);
  assert.equal(parsedMinimal[0].netSalary, 1000);
  assert.equal('备用金扣款' in parsedMinimal[0].fields, false);
  assert.equal('Reserve Fund Deduction' in parsedMinimal[0].fields, false);
  assert.equal('社保扣款' in parsedMinimal[0].fields, false);
  assert.equal('工资税金' in parsedMinimal[0].fields, false);

  // Case 2: Template with partial deduction headers, empty cells vs explicit 0 vs valid amount
  const partialDeductionRows = [
    ['', 'Employee Name', 'Position', 'Basic Salary', 'Reserve Fund Deduction', 'Attendance Deduction', 'Social Security Deduction', 'Employee ID'],
    ['', 'Sokha Meng', 'Developer', 1000, '', 0, 6, 'EMP001'],
  ];
  const parsedPartial = parseSalaryRows(partialDeductionRows, 0, mockEmployees);
  assert.equal(parsedPartial.length, 1);
  assert.equal(parsedPartial[0].fields['Reserve Fund Deduction'], null);
  assert.equal(parsedPartial[0].fields['Attendance Deduction'], 0);
  assert.equal(parsedPartial[0].fields['Social Security Deduction'], 6);
  assert.equal(parsedPartial[0].fields['扣款合计'], 6);
  assert.equal(parsedPartial[0].netSalary, 994);
});

test('detectPayrollFileFormat auto-detects xlsx, xls, csv, and rejects unsupported extensions', () => {
  assert.equal(detectPayrollFileFormat('payroll_2026_12.xlsx'), 'xlsx');
  assert.equal(detectPayrollFileFormat('PAYROLL.XLSX'), 'xlsx');
  assert.equal(detectPayrollFileFormat('legacy_sheet.xls'), 'xls');
  assert.equal(detectPayrollFileFormat('payroll_dec.csv'), 'csv');
  assert.equal(detectPayrollFileFormat('REPORT.CSV'), 'csv');
  assert.equal(detectPayrollFileFormat('upload', 'text/csv'), 'csv');
  assert.equal(detectPayrollFileFormat('notes.txt', 'text/plain'), 'unsupported');
  assert.equal(detectPayrollFileFormat('statement.pdf', 'application/pdf'), 'unsupported');
});

test('parseCSVToRows parses BOM, UTF-8 Khmer/Chinese Unicode, quoted commas, and escaped quotes', () => {
  const csvWithBom =
    '\uFEFF,姓名,岗位,基本工资,应发工资 Net Salary,Telegram Username,Employee ID\r\n' +
    ',"Sokha ""Dev"", Meng (សុខា)","Engineering, R&D","$1,250.50",1250.50,@sokha_dev,EMP001\r\n' +
    ',Li Wei (李伟),Product Lead,2000,2000,@liwei,EMP002\r\n\r\n';

  const rows = parseCSVToRows(csvWithBom);
  assert.equal(rows.length, 3);
  assert.equal(rows[0][1], '姓名');
  assert.equal(rows[1][1], 'Sokha "Dev", Meng (សុខា)');
  assert.equal(rows[1][2], 'Engineering, R&D');
  assert.equal(rows[1][3], '$1,250.50');
  assert.equal(rows[2][6], 'EMP002');
});

test('validateAndParsePayrollSheet imports valid .csv and .xlsx sheets cleanly using shared Cols B-AC mapping', () => {
  const mockEmployees: Employee[] = [
    {
      id: 'emp1',
      employeeId: 'EMP001',
      employeeName: 'Sokha Meng (សុខា)',
      department: 'Engineering',
      position: 'Senior Engineer',
      telegramUsername: '@sokha_dev',
      telegramChatId: '542109876',
      abaAccount: '001 234 567',
      abaAccountName: 'SOKHA MENG',
      status: 'active',
      createdDate: '2026-12-01',
      updatedDate: '2026-12-01',
    },
    {
      id: 'emp2',
      employeeId: 'EMP002',
      employeeName: 'Li Wei (李伟)',
      department: 'Product',
      position: 'Product Lead',
      telegramUsername: '@liwei_pdm',
      telegramChatId: '654321987',
      abaAccount: '002 987 654',
      abaAccountName: 'LI WEI',
      status: 'active',
      createdDate: '2026-12-01',
      updatedDate: '2026-12-01',
    },
  ];

  // 1) Round-trip .xlsx buffer generated from standard B-AE template
  const sampleRows = generateSampleSalaryRows();
  const ws = XLSX.utils.aoa_to_sheet(sampleRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Salary');
  const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const parsedWb = XLSX.read(xlsxBuf, { type: 'buffer' });
  const xlsxRows: unknown[][] = XLSX.utils.sheet_to_json(parsedWb.Sheets[parsedWb.SheetNames[0]], { header: 1 });
  const xlsxValidation = validateAndParsePayrollSheet(xlsxRows, detectHeaderRow(xlsxRows), mockEmployees);

  assert.equal(xlsxValidation.hasErrors, false);
  assert.deepEqual(xlsxValidation.fileErrors, []);
  assert.equal(xlsxValidation.rows.length, 2);
  assert.equal(xlsxValidation.rows[0].netSalary, 2450.5);

  // 2) Valid .csv starting directly in Column A (without blank Col A)
  const csvText =
    'Employee Name,Position,Basic Salary,Performance Bonus,Social Security Deduction,Employee ID\n' +
    'Sokha Meng (សុខា),Senior Engineer,2200,150,50,EMP001\n' +
    'Li Wei (李伟),Product Lead,2000,200,50,EMP002\n';
  const csvRows = parseCSVToRows(csvText);
  const csvValidation = validateAndParsePayrollSheet(csvRows, detectHeaderRow(csvRows), mockEmployees);

  assert.equal(csvValidation.hasErrors, false);
  assert.deepEqual(csvValidation.fileErrors, []);
  assert.equal(csvValidation.rows.length, 2);
  assert.equal(csvValidation.rows[0].employeeId, 'EMP001');
  assert.equal(csvValidation.rows[0].netSalary, 2300);
  assert.equal(csvValidation.rows[1].employeeId, 'EMP002');
  assert.equal(csvValidation.rows[1].netSalary, 2150);
});

test('validateAndParsePayrollSheet blocks missing columns, non-numeric amounts, duplicates, and unmatched IDs', () => {
  const mockEmployees: Employee[] = [
    {
      id: 'emp1',
      employeeId: 'EMP001',
      employeeName: 'Sokha Meng',
      department: 'Engineering',
      position: 'Developer',
      telegramUsername: '@sokha',
      telegramChatId: '542109876',
      abaAccount: '001122',
      abaAccountName: 'SOKHA MENG',
      status: 'active',
      createdDate: '2026-12-01',
      updatedDate: '2026-12-01',
    },
  ];

  // Missing required Employee ID and salary columns
  const missingColsCsv = parseCSVToRows('Employee Name,Position,Notes\nSokha Meng,Developer,Ok\n');
  const missingColsResult = validateAndParsePayrollSheet(missingColsCsv, 0, mockEmployees);
  assert.equal(missingColsResult.hasErrors, true);
  assert.equal(missingColsResult.fileErrors.length, 2);
  assert.match(missingColsResult.fileErrors[0], /Employee ID/i);
  assert.match(missingColsResult.fileErrors[1], /Basic Salary|Net Salary/i);

  // Invalid numeric salary value, duplicate Employee ID, and unmatched Employee ID
  const invalidDataRows = [
    ['', 'Employee Name', 'Position', 'Basic Salary', 'Employee ID'],
    ['', 'Sokha Meng', 'Developer', 'abc_invalid', 'EMP001'],
    ['', 'Sokha Meng Duplicate', 'Developer', 1200, 'EMP001'],
    ['', 'Unknown Staff', 'Staff', 900, 'EMP999'],
  ];
  const invalidResult = validateAndParsePayrollSheet(invalidDataRows, 0, mockEmployees);
  assert.equal(invalidResult.hasErrors, true);
  assert.equal(invalidResult.rows[0].isValid, false);
  assert.match(invalidResult.rows[0].validationErrors[0], /Invalid numeric value 'abc_invalid'/);
  assert.equal(invalidResult.rows[1].isValid, false);
  assert.match(invalidResult.rows[1].validationErrors[0], /Duplicate Employee ID 'EMP001'/);
  assert.equal(invalidResult.rows[2].isValid, false);
  assert.match(invalidResult.rows[2].validationErrors[0], /not found in Employee Directory/);
});

