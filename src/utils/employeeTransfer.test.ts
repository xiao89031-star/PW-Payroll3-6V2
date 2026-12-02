import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { Employee } from '../types';
import {
  EMPLOYEE_EXPORT_HEADERS,
  buildEmployeeCsvContent,
  buildEmployeeExportRows,
  buildEmployeeWorkbook,
  normalizeImportDate,
  parseEmployeeImportRows,
  parseEmployeeSpreadsheetBuffer,
} from './employeeTransfer';

const SAMPLE_EMPLOYEES: Employee[] = [
  {
    id: 'emp_EMP001',
    employeeId: 'EMP001',
    employeeName: 'Sokha Meng (សុខា)',
    idNumber: 'N012345678',
    position: 'Senior Software Engineer',
    department: 'Engineering',
    employmentStartDate: '2024-03-15',
    employeeGroup: 'Engineering',
    telegramUsername: '@sokha_dev',
    telegramChatId: '542109876',
    abaAccount: '001 234 567',
    abaAccountName: 'SOKHA MENG',
    status: 'active',
    createdDate: '2026-01-01T00:00:00.000Z',
    updatedDate: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'emp_EMP002',
    employeeId: 'EMP002',
    employeeName: 'Li Wei (李伟)',
    idNumber: 'E87654321',
    position: 'Product Designer',
    department: 'Product & Design',
    employmentStartDate: '2025-01-10',
    employeeGroup: 'Design',
    telegramUsername: '@liwei_design',
    telegramChatId: '-100912048571',
    abaAccount: '002 987 654',
    abaAccountName: 'LI WEI',
    status: 'inactive',
    createdDate: '2026-01-01T00:00:00.000Z',
    updatedDate: '2026-01-01T00:00:00.000Z',
  },
];

test('buildEmployeeExportRows maps all columns and statuses cleanly', () => {
  const rows = buildEmployeeExportRows(SAMPLE_EMPLOYEES);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]['Employee ID'], 'EMP001');
  assert.equal(rows[0]['Employee Name'], 'Sokha Meng (សុខា)');
  assert.equal(rows[0]['ID / Passport No.'], 'N012345678');
  assert.equal(rows[0]['Employment Start Date'], '2024-03-15');
  assert.equal(rows[0]['Status'], 'Active');
  assert.equal(rows[1]['Status'], 'Inactive');
});

test('CSV export and import round-trips Khmer, Chinese, negative Telegram IDs, and quoted commas', () => {
  const employeesWithComma: Employee[] = [
    ...SAMPLE_EMPLOYEES,
    {
      ...SAMPLE_EMPLOYEES[0],
      id: 'emp_EMP003',
      employeeId: 'EMP003',
      employeeName: 'Chen, Ming (陈明)',
      position: 'Lead, Operations',
      status: 'active',
    },
  ];

  const csv = buildEmployeeCsvContent(employeesWithComma);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV should include UTF-8 BOM for Excel compatibility');

  const bytes = new TextEncoder().encode(csv);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const parsedRaw = parseEmployeeSpreadsheetBuffer(buffer, 'employees.csv');
  const result = parseEmployeeImportRows(parsedRaw, [], '2026-11-22T00:00:00.000Z');

  assert.equal(result.validEmployees.length, 3);
  assert.equal(result.skippedDuplicates.length, 0);
  assert.equal(result.invalidRowCount, 0);
  assert.equal(result.validEmployees[0].employeeName, 'Sokha Meng (សុខា)');
  assert.equal(result.validEmployees[1].employeeName, 'Li Wei (李伟)');
  assert.equal(result.validEmployees[1].telegramChatId, '-100912048571');
  assert.equal(result.validEmployees[1].status, 'inactive');
  assert.equal(result.validEmployees[2].employeeName, 'Chen, Ming (陈明)');
  assert.equal(result.validEmployees[2].position, 'Lead, Operations');
});

test('XLSX export and import round-trips cleanly including empty template header row', () => {
  // Non-empty workbook
  const wb = buildEmployeeWorkbook(SAMPLE_EMPLOYEES);
  const xlsxBuf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const rawRows = parseEmployeeSpreadsheetBuffer(xlsxBuf, 'Employee_Directory.xlsx');
  const parsed = parseEmployeeImportRows(rawRows, ['EMP001'], '2026-11-22T00:00:00.000Z');

  assert.equal(parsed.skippedDuplicates.length, 1);
  assert.equal(parsed.skippedDuplicates[0], 'EMP001');
  assert.equal(parsed.validEmployees.length, 1);
  assert.equal(parsed.validEmployees[0].employeeId, 'EMP002');
  assert.equal(parsed.validEmployees[0].employmentStartDate, '2025-01-10');

  // Empty template workbook still includes canonical headers
  const emptyWb = buildEmployeeWorkbook([]);
  const sheet = emptyWb.Sheets['Employees'];
  const headerMatrix = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
  assert.deepEqual(headerMatrix[0], [...EMPLOYEE_EXPORT_HEADERS]);
});

test('parseEmployeeImportRows supports Chinese headers, Excel serial dates, deduplication, and invalid rows', () => {
  const rawRows: Record<string, unknown>[] = [
    {
      工号: 'emp010',
      姓名: '王芳',
      证件号: 'G99887766',
      职位: '财务主管',
      入职日期: 45366, // 2024-03-15 in Excel serial date
      员工分组: 'Finance',
      'Telegram 用户名': '@wangfang',
      'Chat ID': '901234567',
      'ABA 银行账号': '009 111 222',
      员工状态: '在职',
    },
    {
      工号: 'EMP010', // duplicate within same file
      姓名: '王芳重复',
    },
    {
      工号: '', // invalid missing ID
      姓名: 'Missing ID Staff',
    },
    {
      'Employee ID': 'EMP011',
      'Employee Name': 'Inactive Staff',
      'Start Date': '2025/2/5',
      Status: '离职',
    },
  ];

  const result = parseEmployeeImportRows(rawRows, [], '2026-11-22T00:00:00.000Z');
  assert.equal(result.validEmployees.length, 2);
  assert.deepEqual(result.skippedDuplicates, ['EMP010']);
  assert.equal(result.invalidRowCount, 1);

  assert.equal(result.validEmployees[0].employeeId, 'EMP010');
  assert.equal(result.validEmployees[0].employeeName, '王芳');
  assert.equal(result.validEmployees[0].employmentStartDate, '2024-03-15');
  assert.equal(result.validEmployees[0].status, 'active');

  assert.equal(result.validEmployees[1].employeeId, 'EMP011');
  assert.equal(result.validEmployees[1].employmentStartDate, '2025-02-05');
  assert.equal(result.validEmployees[1].status, 'inactive');
});

test('normalizeImportDate rejects impossible calendar dates and handles ISO strings', () => {
  assert.equal(normalizeImportDate('2026-02-30'), undefined);
  assert.equal(normalizeImportDate('2026-04-12'), '2026-04-12');
  assert.equal(normalizeImportDate('2026/4/5'), '2026-04-05');
  assert.equal(normalizeImportDate(45366), '2024-03-15');
  assert.equal(normalizeImportDate('not-a-date'), undefined);
});
