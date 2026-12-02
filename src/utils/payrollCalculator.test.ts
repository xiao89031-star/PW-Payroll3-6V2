import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAYROLL_KEYS,
  OPTIONAL_ALLOWANCE_KEYS,
  PREDEFINED_DEDUCTION_KEYS,
  getPayrollFieldRole,
  isOptionalAllowanceVisible,
  resolveImportedColumnLabel,
  isDeductionFieldVisible,
  formatCurrencyDisplay,
  parseNumericValue,
  validateEditableFieldInput,
  validateCustomSalaryItemInput,
  sanitizeCustomSalaryItems,
  calculateOvertimeLineTotal,
  validateOvertimeRecordInput,
  sanitizeOvertimeRecords,
  calculatePayrollBreakdown,
  validateAttendanceValues,
  mergeImportedPayrollRecords,
  buildSyncedProfileUpdateForRecord,
  buildPayrollAuditDiff,
} from './payrollCalculator';
import {
  formatPayrollMonthTitle,
  formatTelegramSalaryDetails,
  formatTelegramSalaryNotification,
  maskAbaAccountNumber,
} from './telegramHelpers';
import { generatePayrollCSVString } from './excelParser';
import { processPayrollRecordSave, processPayrollRecordUnlock } from '../../server';
import { CustomSalaryItem, Employee, OvertimeRecord, PayrollRecord } from '../types';

test('getPayrollFieldRole enforces strict profile_readonly, editable, and calculated_readonly separation', () => {
  // A. Employee Profile Fields - Read Only
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.NAME), 'profile_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.ID_NUMBER), 'profile_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.POSITION), 'profile_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.ABA_ACCOUNT), 'profile_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.ABA_NAME), 'profile_readonly');

  // C. System-Calculated Read-Only Fields
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.DAILY_WAGE), 'calculated_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.TOTAL_ALLOWANCES), 'calculated_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.TOTAL_DEDUCTIONS), 'calculated_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.GROSS_SALARY), 'calculated_readonly');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.NET_SALARY), 'calculated_readonly');

  // B. Editable Salary & Attendance Fields
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.LEAVE_RULES), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.BASIC_SALARY), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.EXPECTED_ATTENDANCE), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.ACTUAL_ATTENDANCE), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.OVERTIME_DAYS), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.OVERTIME_PAY), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.HOLIDAY_PAY), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.PERFORMANCE_BONUS), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.OTHER_ALLOWANCES), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.RESERVE_FUND_DEDUCTION), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.EQUIPMENT_DEDUCTION), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.ATTENDANCE_DEDUCTION), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.BUSINESS_DEDUCTION), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.ADVANCE_SALARY), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.SPOUSE_INFO), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.CHILDREN_INFO), 'editable');
  assert.equal(getPayrollFieldRole(PAYROLL_KEYS.SALARY_TAX), 'editable');
});

test('calculatePayrollBreakdown reproduces October 2026 payroll sheet exact figures', () => {
  const employee: Employee = {
    id: 'emp_EMP001',
    employeeId: 'EMP001',
    employeeName: 'LY Mi',
    idNumber: '23424',
    position: '司机管理',
    department: '司机管理',
    telegramUsername: '@ly_mi',
    telegramChatId: '542109876',
    abaAccount: '43435',
    abaAccountName: 'Ly Mi',
    status: 'active',
    createdDate: '2026-10-01',
    updatedDate: '2026-10-01',
  };

  // Triggering BASIC_SALARY recalculation derives I = 700 / 23 = 30.43 and M = (700 / 23) * 4 = 121.74
  const calc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.LEAVE_RULES]: '月休4',
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 23,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 23,
      [PAYROLL_KEYS.OVERTIME_DAYS]: 4,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 26,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
      [PAYROLL_KEYS.SALARY_TAX]: 35.8,
      // Attempted manual stale totals in raw data must be overwritten by system calculation
      [PAYROLL_KEYS.TOTAL_ALLOWANCES]: 9999,
      [PAYROLL_KEYS.TOTAL_DEDUCTIONS]: 9999,
      [PAYROLL_KEYS.GROSS_SALARY]: 9999,
      [PAYROLL_KEYS.NET_SALARY]: 9999,
    },
    {
      changedKey: PAYROLL_KEYS.BASIC_SALARY,
      employee,
    }
  );

  assert.equal(calc.dailyWage, 30.43);
  assert.equal(calc.earnedBasicSalary, 700);
  assert.equal(calc.overtimePay, 121.74);
  assert.equal(calc.totalOvertime, 121.74);
  assert.equal(calc.totalAllowances, 0);
  assert.equal(calc.totalDeductions, 67.8); // 26 + 6 + 35.80
  assert.equal(calc.grossSalary, 821.74); // 700 + 121.74 + 0 (never subtracts deductions)
  assert.equal(calc.netSalary, 753.94); // 821.74 - 67.80

  // Profile fields must be synced from employee directory
  assert.equal(calc.salaryFields[PAYROLL_KEYS.NAME], 'LY Mi');
  assert.equal(calc.salaryFields[PAYROLL_KEYS.ID_NUMBER], '23424');
  assert.equal(calc.salaryFields[PAYROLL_KEYS.POSITION], '司机管理');
  assert.equal(calc.salaryFields[PAYROLL_KEYS.ABA_ACCOUNT], '43435');
  assert.equal(calc.salaryFields[PAYROLL_KEYS.ABA_NAME], 'Ly Mi');
});

test('calculatePayrollBreakdown always auto-calculates Daily Wage from Basic Salary / Expected Attendance and recalculates on any change', () => {
  const initial = calculatePayrollBreakdown({
    [PAYROLL_KEYS.BASIC_SALARY]: 1000,
    [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 25,
    [PAYROLL_KEYS.OVERTIME_DAYS]: 2,
    [PAYROLL_KEYS.DAILY_WAGE]: 45, // stale/manual value ignored -> always auto-calculated 1000 / 25 = 40
    [PAYROLL_KEYS.OVERTIME_PAY]: 100,
    [PAYROLL_KEYS.PERFORMANCE_BONUS]: 50,
    [PAYROLL_KEYS.ADVANCE_SALARY]: 100,
    [PAYROLL_KEYS.SALARY_TAX]: 25,
  });

  assert.equal(initial.dailyWage, 40);
  assert.equal(initial.overtimePay, 100);
  assert.equal(initial.totalOvertime, 100);
  assert.equal(initial.totalAllowances, 50);
  assert.equal(initial.totalDeductions, 125); // Advance Salary (100) + Salary Tax (25)
  assert.equal(initial.grossSalary, 1150); // 1000 + 100 + 50
  assert.equal(initial.netSalary, 1025); // 1150 - 125

  // Updating OVERTIME_DAYS uses (H/J) * L cleanly
  const afterOtEdit = calculatePayrollBreakdown(
    {
      ...initial.salaryFields,
      [PAYROLL_KEYS.OVERTIME_DAYS]: 3,
    },
    { changedKey: PAYROLL_KEYS.OVERTIME_DAYS }
  );
  assert.equal(afterOtEdit.overtimePay, 120); // (1000 / 25) * 3
  assert.equal(afterOtEdit.totalOvertime, 120);
  assert.equal(afterOtEdit.totalAllowances, 50);
  assert.equal(afterOtEdit.grossSalary, 1170);
  assert.equal(afterOtEdit.netSalary, 1045);
});

test('validateEditableFieldInput handles empty optional fields, explicit 0, and rejects NaN or negative values', () => {
  assert.deepEqual(validateEditableFieldInput('', 'Performance Bonus'), { valid: true, value: null });
  assert.deepEqual(validateEditableFieldInput('   ', 'Salary Tax'), { valid: true, value: null });
  assert.deepEqual(validateEditableFieldInput('0', 'Attendance Deduction'), { valid: true, value: 0 });
  assert.deepEqual(validateEditableFieldInput('0.00', 'Holiday Pay'), { valid: true, value: 0 });
  assert.deepEqual(validateEditableFieldInput('$123.456', 'Basic Salary'), { valid: true, value: 123.46 });

  assert.equal(validateEditableFieldInput('abc', 'Basic Salary').valid, false);
  assert.equal(validateEditableFieldInput('12abc', 'Overtime Pay').valid, false);
  assert.equal(validateEditableFieldInput('NaN', 'Salary Tax').valid, false);
  assert.equal(validateEditableFieldInput('-10', 'Performance Bonus').valid, false);
  assert.equal(parseNumericValue('bad'), null);
});

test('buildSyncedProfileUpdateForRecord updates profile columns without altering salary amounts', () => {
  const existingRecord: PayrollRecord = {
    payrollRecordId: '2026-10_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2026-10',
    employeeName: 'Old Name',
    position: 'Old Role',
    telegramUsername: '@old',
    telegramChatId: '542109876',
    telegramBindingStatus: 'registered',
    netSalary: 753.94,
    salaryFields: {
      [PAYROLL_KEYS.NAME]: 'Old Name',
      [PAYROLL_KEYS.ID_NUMBER]: '11111',
      [PAYROLL_KEYS.POSITION]: 'Old Role',
      [PAYROLL_KEYS.ABA_ACCOUNT]: '99999',
      [PAYROLL_KEYS.ABA_NAME]: 'OLD NAME',
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.NET_SALARY]: 753.94,
    },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-10-01',
    updatedDate: '2026-10-01',
  };

  const syncUpdate = buildSyncedProfileUpdateForRecord(existingRecord, {
    employeeName: 'LY Mi',
    idNumber: '23424',
    position: '司机管理',
    abaAccount: '43435',
    abaAccountName: 'Ly Mi',
  });

  assert.equal(syncUpdate.employeeName, 'LY Mi');
  assert.equal(syncUpdate.position, '司机管理');
  assert.equal(syncUpdate.salaryFields?.[PAYROLL_KEYS.NAME], 'LY Mi');
  assert.equal(syncUpdate.salaryFields?.[PAYROLL_KEYS.ID_NUMBER], '23424');
  assert.equal(syncUpdate.salaryFields?.[PAYROLL_KEYS.POSITION], '司机管理');
  assert.equal(syncUpdate.salaryFields?.[PAYROLL_KEYS.ABA_ACCOUNT], '43435');
  assert.equal(syncUpdate.salaryFields?.[PAYROLL_KEYS.ABA_NAME], 'Ly Mi');
  assert.equal(syncUpdate.salaryFields?.[PAYROLL_KEYS.BASIC_SALARY], 700);
  assert.equal(syncUpdate.salaryFields?.[PAYROLL_KEYS.NET_SALARY], 753.94);
});

test('buildPayrollAuditDiff logs user, timestamp, period, employeeId, and changed fields', () => {
  const before: PayrollRecord = {
    payrollRecordId: '2026-10_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2026-10',
    employeeName: 'LY Mi',
    position: '司机管理',
    telegramChatId: '542109876',
    netSalary: 753.94,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: null,
      [PAYROLL_KEYS.NET_SALARY]: 753.94,
    },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-10-01',
    updatedDate: '2026-10-01',
  };

  const diff = buildPayrollAuditDiff(
    before,
    {
      netSalary: 853.94,
      salaryFields: {
        [PAYROLL_KEYS.BASIC_SALARY]: 700,
        [PAYROLL_KEYS.PERFORMANCE_BONUS]: 100,
        [PAYROLL_KEYS.NET_SALARY]: 853.94,
      },
    },
    'hr@primeway.com',
    '2026-10-31T10:00:00.000Z'
  );

  assert.ok(diff.includes('EMP001'));
  assert.ok(diff.includes('2026-10'));
  assert.ok(diff.includes('hr@primeway.com'));
  assert.ok(diff.includes('2026-10-31T10:00:00.000Z'));
  assert.ok(diff.includes('Net Salary: $753.94 -> $853.94'));
  assert.ok(diff.includes('业绩奖励: (empty) -> 100'));
});

test('formatTelegramSalaryDetails renders clean English mobile-friendly breakdown with private ABA details, hidden Daily Wage & OT units, and hidden empty/zero optional fields', () => {
  assert.equal(formatPayrollMonthTitle('2026-10'), '10-2026');

  const record: PayrollRecord = {
    payrollRecordId: '2026-10_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2026-10',
    employeeName: 'LY Mi',
    position: '司机管理',
    telegramChatId: '542109876',
    netSalary: 753.94,
    salaryFields: {
      [PAYROLL_KEYS.NAME]: 'LY Mi',
      [PAYROLL_KEYS.ID_NUMBER]: '23424',
      [PAYROLL_KEYS.POSITION]: '司机管理',
      [PAYROLL_KEYS.LEAVE_RULES]: '月休4',
      [PAYROLL_KEYS.ABA_ACCOUNT]: '43435999999',
      [PAYROLL_KEYS.ABA_NAME]: 'Ly Mi',
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.DAILY_WAGE]: 30.43,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 23,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 23,
      [PAYROLL_KEYS.OVERTIME_DAYS]: 4,
      [PAYROLL_KEYS.OVERTIME_PAY]: 121.74,
      [PAYROLL_KEYS.HOLIDAY_PAY]: null, // Empty -> hidden
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 0, // Zero optional allowance -> hidden in Telegram
      [PAYROLL_KEYS.OTHER_ALLOWANCES]: null, // Empty -> hidden
      [PAYROLL_KEYS.TOTAL_ALLOWANCES]: 0,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: null,
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: null,
      [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: null,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 26,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
      [PAYROLL_KEYS.TOTAL_DEDUCTIONS]: 32,
      [PAYROLL_KEYS.GROSS_SALARY]: 821.74,
      [PAYROLL_KEYS.ADVANCE_SALARY]: null,
      [PAYROLL_KEYS.SPOUSE_INFO]: null,
      [PAYROLL_KEYS.CHILDREN_INFO]: null,
      [PAYROLL_KEYS.SALARY_TAX]: 35.8,
      [PAYROLL_KEYS.NET_SALARY]: 753.94,
    },
    messageStatus: 'sent',
    telegramMessageId: 1001,
    confirmationStatus: 'pending',
    createdDate: '2026-10-01',
    updatedDate: '2026-10-01',
  };

  const msg = formatTelegramSalaryDetails(record);

  assert.equal(/[\u1780-\u17FF]/.test(msg), false, 'Employee-facing Telegram details must contain zero Khmer characters');
  assert.ok(msg.includes('Prime Way – Full Salary Details'));
  assert.ok(msg.includes('<b>A. Employee Information</b>'));
  assert.ok(msg.includes('Name: LY Mi'));
  assert.ok(msg.includes('Employee ID: <code>EMP001</code>'));
  assert.ok(msg.includes('Position: 司机管理'));
  assert.ok(msg.includes('• Payroll Month: 10-2026'));
  assert.ok(!msg.includes('October 2026'));
  assert.ok(msg.includes('ABA Account: <code>******9999</code>'));
  assert.ok(!msg.includes('43435999999'), 'Full ABA bank account number must never be exposed');
  assert.ok(msg.includes('ABA Account Name: Ly Mi'));

  assert.ok(msg.includes('<b>B. Earnings</b>'));
  assert.ok(msg.includes('Basic Salary: $700.00'));
  assert.ok(msg.includes('Attendance: 23 / 23 days'));
  assert.ok(msg.includes('Earned Basic Salary: $700.00'));
  assert.ok(msg.includes('Overtime: $121.74'));
  assert.ok(msg.includes('<b>Total Earnings: $821.74</b>'));

  assert.ok(msg.includes('<b>C. Deductions</b>'));
  assert.ok(msg.includes('Business Deduction: $26.00'));
  assert.ok(msg.includes('Social Security (NSSF): $6.00'));
  assert.ok(msg.includes('Salary Tax: $35.80'));
  assert.ok(msg.includes('<b>Total Deductions: $67.80</b>'));

  assert.ok(msg.includes('<b>D. Salary Summary</b>'));
  assert.ok(msg.includes('Total Earnings: $821.74'));
  assert.ok(msg.includes('Total Deductions: -$67.80'));
  assert.ok(msg.includes('<b>Net Salary: $753.94</b>'));

  // Hidden fields in Telegram (Daily Wage, Overtime Days/Hours/Rates, empty/zero optional fields, USD suffix)
  assert.ok(!msg.includes('$30.43'));
  assert.ok(!msg.includes('Daily Wage'));
  assert.ok(!msg.includes('Overtime Days'));
  assert.ok(!msg.includes('Holiday Pay'));
  assert.ok(!msg.includes('Performance Bonus'));
  assert.ok(!msg.includes('Other Allowances'));
  assert.ok(!msg.includes('Allowances:'));
  assert.ok(!msg.includes('Reserve Fund'));
  assert.ok(!msg.includes('Equipment'));
  assert.ok(!msg.includes('Attendance Deduction'));
  assert.ok(!msg.includes('Advance Salary'));
  assert.ok(!msg.includes('USD'));
});

test('calculatePayrollBreakdown handles Khmer/English custom items with integer-cent precision and no double deduction', () => {
  const customAllowances: CustomSalaryItem[] = [
    {
      id: 'allow_1',
      label: 'ប្រាក់ឧបត្ថម្ភអាហារ / Meal Allowance',
      description: 'Monthly lunch allowance',
      amount: 0.1,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    },
    {
      id: 'allow_2',
      label: 'ទូរស័ព្ទ',
      amount: 0.2,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    },
  ];
  const customDeductions: CustomSalaryItem[] = [
    {
      id: 'ded_1',
      label: 'ការកាត់ប្រាក់ឯកសណ្ឋាន / Uniform Fee',
      amount: 15.5,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    },
  ];

  const calc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 500,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 50,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 10,
      [PAYROLL_KEYS.ADVANCE_SALARY]: 100,
      [PAYROLL_KEYS.SALARY_TAX]: 20,
    },
    {
      customAllowances,
      customDeductions,
      forceCalculateTotals: true,
    }
  );

  // 0.1 + 0.2 must be exact 0.30 + 50 = 50.30
  assert.equal(calc.customAllowancesTotal, 0.3);
  assert.equal(calc.totalAllowances, 50.3);
  // Total Deductions includes all deductions once: 10 + 15.50 + 100 + 20 = 145.50
  assert.equal(calc.customDeductionsTotal, 15.5);
  assert.equal(calc.totalDeductions, 145.5);
  // Gross = 500 + 50.30 = 550.30 (never subtracts deductions)
  assert.equal(calc.grossSalary, 550.3);
  // Net = 550.30 - 145.50 = 404.80 (no double deduction)
  assert.equal(calc.netSalary, 404.8);
});

test('validateCustomSalaryItemInput & sanitizeCustomSalaryItems preserve Khmer/English and reject invalid amounts', () => {
  assert.equal(validateCustomSalaryItemInput({ label: '  ', amount: 10 }).valid, false);
  assert.equal(validateCustomSalaryItemInput({ label: 'Fuel', amount: -5 }).valid, false);
  assert.equal(validateCustomSalaryItemInput({ label: 'Fuel', amount: 'abc' }).valid, false);

  const valid = validateCustomSalaryItemInput({
    label: 'ប្រាក់ឧបត្ថម្ភប្រេងឥន្ធនៈ',
    amount: '$25.50',
    description: 'Fuel support',
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.label, 'ប្រាក់ឧបត្ថម្ភប្រេងឥន្ធនៈ');
  assert.equal(valid.amount, 25.5);

  assert.throws(() => {
    sanitizeCustomSalaryItems([{ label: 'Bad', amount: -1 }], { strict: true });
  });
});

test('formatTelegramSalaryDetails and generatePayrollCSVString include custom allowances and deductions verbatim', () => {
  const rec: PayrollRecord = {
    payrollRecordId: '2026-10_EMP009',
    employeeId: 'EMP009',
    payrollMonth: '2026-10',
    employeeName: 'Sokha',
    position: 'Driver',
    telegramChatId: '542109876',
    netSalary: 535,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 500,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 10,
      [PAYROLL_KEYS.TOTAL_ALLOWANCES]: 55,
      [PAYROLL_KEYS.TOTAL_DEDUCTIONS]: 20,
      [PAYROLL_KEYS.GROSS_SALARY]: 535,
      [PAYROLL_KEYS.NET_SALARY]: 535,
    },
    customAllowances: [
      {
        id: 'a1',
        label: 'ប្រាក់ឧបត្ថម្ភអាហារ',
        amount: 55,
        createdAt: '2026-10-01',
        updatedAt: '2026-10-01',
      },
    ],
    customDeductions: [
      {
        id: 'd1',
        label: 'Parking Fee',
        amount: 10,
        createdAt: '2026-10-01',
        updatedAt: '2026-10-01',
      },
    ],
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-10-01',
    updatedDate: '2026-10-01',
  };

  const tgText = formatTelegramSalaryDetails(rec);
  assert.equal(/[\u1780-\u17FF]/.test(tgText), false);
  // Allowances display total only in Telegram (no individual allowance items)
  assert.ok(!tgText.includes('ប្រាក់ឧបត្ថម្ភអាហារ'));
  assert.ok(tgText.includes('• Allowances: $55.00'));
  // Deductions display all itemized custom deductions + total
  assert.ok(tgText.includes('Parking Fee: $10.00'));
  assert.ok(tgText.includes('<b>Total Deductions: $20.00</b>'));
  assert.ok(tgText.includes('<b>Net Salary: $535.00</b>'));
  // Never expose internal custom item IDs or Col_ letters
  assert.ok(!tgText.includes('a1'));
  assert.ok(!tgText.includes('Col_'));

  const csv = generatePayrollCSVString([rec]);
  assert.ok(csv.includes('Allowance: ប្រាក់ឧបត្ថម្ភអាហារ'));
  assert.ok(csv.includes('Deduction: Parking Fee'));
  assert.ok(csv.includes('535.00'));
});

test('processPayrollRecordSave enforces RBAC, ignores forged totals, blocks locked records, and supports audit-logged unlock', async () => {
  const baseRecord: PayrollRecord = {
    payrollRecordId: '2026-11_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2026-11',
    employeeName: 'LY Mi',
    position: '司机管理',
    telegramChatId: '542109876',
    netSalary: 700,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.NET_SALARY]: 700,
    },
    customAllowances: [],
    customDeductions: [],
    messageStatus: 'sent',
    confirmationStatus: 'confirmed',
    confirmedAt: '2026-11-10T10:00:00.000Z',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-10T10:00:00.000Z',
  };

  let store: PayrollRecord = { ...baseRecord };
  const audits: Array<{ action: string; details: string; actor: string }> = [];

  const deps = {
    getExistingRecord: async () => store,
    getEmployeeById: async () => ({
      employeeId: 'EMP001',
      employeeName: 'LY Mi',
      position: '司机管理',
      telegramUsername: '@ly_mi',
      telegramChatId: '542109876',
      abaAccount: '43435',
      abaAccountName: 'Ly Mi',
      status: 'active' as const,
      createdDate: '2026-11-01',
      updatedDate: '2026-11-01',
    }),
    saveRecord: async (rec: PayrollRecord) => {
      store = rec;
      return true;
    },
    saveAuditLog: async (action: string, details: string, actor: string) => {
      audits.push({ action, details, actor });
      return true;
    },
  };

  // 1. User without 'payroll' permission is rejected (403)
  const denied = await processPayrollRecordSave(
    {
      recordId: store.payrollRecordId,
      adminEmail: 'viewer@primeway.com',
      role: 'hr_manager',
      permissions: ['employees'],
      body: { salaryFields: { [PAYROLL_KEYS.BASIC_SALARY]: 800 } },
    },
    deps
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.ok, false);

  // 2. Confirmed record blocks edits without unlock (409)
  const blocked = await processPayrollRecordSave(
    {
      recordId: store.payrollRecordId,
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      body: { salaryFields: { [PAYROLL_KEYS.BASIC_SALARY]: 800 } },
    },
    deps
  );
  assert.equal(blocked.status, 409);
  assert.equal(blocked.ok, false);

  // 3. Unlock with reason transitions to pending & preserves confirmedAt in AuditLog
  const unlocked = await processPayrollRecordUnlock(
    {
      recordId: store.payrollRecordId,
      reason: 'Need to add meal allowance',
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
    },
    deps
  );
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.ok, true);
  assert.equal(store.confirmationStatus, 'pending');
  assert.ok(audits.some((a) => a.action === 'payroll_record_unlocked' && a.details.includes('Need to add meal allowance')));

  // 4. Subsequent save recalculates totals server-side and ignores forged client totals
  const saved = await processPayrollRecordSave(
    {
      recordId: store.payrollRecordId,
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      body: {
        salaryFields: {
          [PAYROLL_KEYS.BASIC_SALARY]: 800,
          [PAYROLL_KEYS.TOTAL_ALLOWANCES]: 99999,
          [PAYROLL_KEYS.NET_SALARY]: 99999,
        },
        customAllowances: [{ id: 'c1', label: 'Meal', amount: 40 }],
        customDeductions: [{ id: 'd1', label: 'Uniform', amount: 15 }],
      },
    },
    deps
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.ok, true);
  assert.equal(saved.record?.netSalary, 825);
  assert.equal(saved.record?.salaryFields[PAYROLL_KEYS.TOTAL_ALLOWANCES], 40);
  assert.equal(saved.record?.salaryFields[PAYROLL_KEYS.TOTAL_DEDUCTIONS], 15);
  assert.equal(saved.record?.salaryFields[PAYROLL_KEYS.NET_SALARY], 825);
  assert.ok(audits.some((a) => a.action === 'payroll_record_updated' && a.details.includes('+Custom Allowance "Meal": $40.00')));
});

test('isDeductionFieldVisible hides absent/empty deductions, preserves explicit 0, and Telegram follows dynamic deduction rules', () => {
  // 1. Record with NO deduction fields at all
  const noDeductionsRecord: PayrollRecord = {
    payrollRecordId: '2026-11_EMP010',
    employeeId: 'EMP010',
    payrollMonth: '2026-11',
    employeeName: 'Bora Sok',
    position: 'Technician',
    telegramChatId: '542109876',
    netSalary: 900,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 900,
    },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };

  for (const key of PREDEFINED_DEDUCTION_KEYS) {
    assert.equal(isDeductionFieldVisible(noDeductionsRecord.salaryFields, key), false);
  }
  const tgNoDed = formatTelegramSalaryDetails(noDeductionsRecord);
  assert.ok(!tgNoDed.includes('<b>C. Deductions</b>'));
  assert.ok(!tgNoDed.includes('Reserve Fund'));
  assert.ok(!tgNoDed.includes('Equipment'));
  assert.ok(!tgNoDed.includes('Attendance Deduction'));
  assert.ok(!tgNoDed.includes('Business Deduction'));
  assert.ok(!tgNoDed.includes('Social Security'));
  assert.ok(!tgNoDed.includes('Advance Salary'));
  assert.ok(!tgNoDed.includes('Salary Tax'));
  assert.ok(!tgNoDed.includes('$0.00'));

  // 2. Record with empty cells (null/''), explicit 0, Social Security Deduction ($6), and Khmer/English Custom Deduction ($20)
  const partialRecord: PayrollRecord = {
    ...noDeductionsRecord,
    payrollRecordId: '2026-11_EMP011',
    employeeId: 'EMP011',
    netSalary: 874,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 900,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: null,
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: '',
      [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 0,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
    },
    customDeductions: [
      {
        id: 'ded_loan_1',
        label: 'ប្រាក់កម្ចីផ្ទាល់ខ្លួន / Personal Loan',
        description: 'Installment #1',
        amount: 20,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ],
  };

  assert.equal(isDeductionFieldVisible(partialRecord.salaryFields, PAYROLL_KEYS.RESERVE_FUND_DEDUCTION), false);
  assert.equal(isDeductionFieldVisible(partialRecord.salaryFields, PAYROLL_KEYS.EQUIPMENT_DEDUCTION), false);
  assert.equal(isDeductionFieldVisible(partialRecord.salaryFields, PAYROLL_KEYS.BUSINESS_DEDUCTION), false);
  assert.equal(isDeductionFieldVisible(partialRecord.salaryFields, PAYROLL_KEYS.ADVANCE_SALARY), false);
  assert.equal(isDeductionFieldVisible(partialRecord.salaryFields, PAYROLL_KEYS.SALARY_TAX), false);
  assert.equal(isDeductionFieldVisible(partialRecord.salaryFields, PAYROLL_KEYS.ATTENDANCE_DEDUCTION), true);
  assert.equal(isDeductionFieldVisible(partialRecord.salaryFields, PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION), true);

  const calcPartial = calculatePayrollBreakdown(partialRecord.salaryFields, {
    customDeductions: partialRecord.customDeductions,
    forceCalculateTotals: true,
  });
  assert.equal(calcPartial.totalDeductions, 26);
  assert.equal(calcPartial.netSalary, 874);

  const tgPartial = formatTelegramSalaryDetails(partialRecord);
  assert.equal(tgPartial.includes('៖'), false);
  assert.ok(tgPartial.includes('<b>C. Deductions</b>'));
  assert.ok(!tgPartial.includes('Attendance Deduction'));
  assert.ok(!tgPartial.includes('$0.00'));
  assert.ok(tgPartial.includes('Social Security (NSSF): $6.00'));
  assert.ok(tgPartial.includes('ប្រាក់កម្ចីផ្ទាល់ខ្លួន / Personal Loan: $20.00'));
  assert.ok(tgPartial.includes('Total Deductions: $26.00'));
  assert.ok(!tgPartial.includes('Reserve Fund'));
  assert.ok(!tgPartial.includes('Equipment'));
  assert.ok(!tgPartial.includes('Business Deduction'));
  assert.ok(!tgPartial.includes('Advance Salary'));
  assert.ok(!tgPartial.includes('Salary Tax'));
});

test('OPTIONAL_ALLOWANCE_KEYS visibility & resolveImportedColumnLabel respect imported columns, explicit 0, and empty values', () => {
  const emptyFields = { [PAYROLL_KEYS.BASIC_SALARY]: 800, [PAYROLL_KEYS.HOLIDAY_PAY]: null, [PAYROLL_KEYS.OTHER_ALLOWANCES]: '' };
  for (const key of OPTIONAL_ALLOWANCE_KEYS) {
    assert.equal(isOptionalAllowanceVisible(emptyFields, key), false);
  }

  const importedFields = {
    [PAYROLL_KEYS.BASIC_SALARY]: 800,
    'Holiday Pay': 0, // Explicit zero must stay visible and retain exact imported title
    'Other Allowance': 45.5,
  };
  assert.equal(isOptionalAllowanceVisible(importedFields, PAYROLL_KEYS.HOLIDAY_PAY), true);
  assert.equal(isOptionalAllowanceVisible(importedFields, PAYROLL_KEYS.PERFORMANCE_BONUS), false);
  assert.equal(isOptionalAllowanceVisible(importedFields, PAYROLL_KEYS.OTHER_ALLOWANCES), true);

  assert.equal(resolveImportedColumnLabel(importedFields, PAYROLL_KEYS.HOLIDAY_PAY, '节假日薪资'), 'Holiday Pay');
  assert.equal(resolveImportedColumnLabel(importedFields, PAYROLL_KEYS.OTHER_ALLOWANCES, '其他补贴'), 'Other Allowance');
  assert.equal(resolveImportedColumnLabel(importedFields, PAYROLL_KEYS.PERFORMANCE_BONUS, '业绩奖励'), '业绩奖励');
});

test('Overtime validation, By Hour & By Day math, multiple entries, non-double-counting, and deletion sync', async () => {
  // Invalid inputs rejected
  assert.equal(validateOvertimeRecordInput({ type: '   ', unit: 'hour', quantity: 2, rate: 5 }).valid, false);
  assert.equal(validateOvertimeRecordInput({ type: 'OT', unit: 'week', quantity: 2, rate: 5 }).valid, false);
  assert.equal(validateOvertimeRecordInput({ type: 'OT', unit: 'hour', quantity: -1, rate: 5 }).valid, false);
  assert.equal(validateOvertimeRecordInput({ type: 'OT', unit: 'day', quantity: 2, rate: 'abc' }).valid, false);
  assert.equal(validateOvertimeRecordInput({ type: 'OT', unit: 'day', quantity: 0, rate: 5 }).valid, false);

  assert.throws(() => {
    sanitizeOvertimeRecords([{ type: 'Bad', unit: 'hour', quantity: -3, rate: 10 }], { strict: true });
  });

  // Decimal accuracy
  assert.equal(calculateOvertimeLineTotal(1.5, 20.5), 30.75);
  assert.equal(calculateOvertimeLineTotal(2.5, 4.25), 10.63);

  const hourCheck = validateOvertimeRecordInput({
    type: 'ថែមម៉ោងពេលយប់ / Night OT',
    unit: 'hour',
    quantity: '5',
    rate: '$3',
  });
  assert.equal(hourCheck.valid, true);
  assert.equal(hourCheck.total, 15);

  const dayCheck = validateOvertimeRecordInput({
    type: 'Weekend Shift',
    unit: 'day',
    quantity: 1,
    rate: 20,
  });
  assert.equal(dayCheck.valid, true);
  assert.equal(dayCheck.total, 20);

  const overtimeRecords: OvertimeRecord[] = [
    {
      id: 'ot_1',
      type: hourCheck.type!,
      unit: hourCheck.unit!,
      quantity: hourCheck.quantity!,
      rate: hourCheck.rate!,
      total: hourCheck.total!,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
    {
      id: 'ot_2',
      type: dayCheck.type!,
      unit: dayCheck.unit!,
      quantity: dayCheck.quantity!,
      rate: dayCheck.rate!,
      total: dayCheck.total!,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];

  // Legacy imported OVERTIME_PAY ($121.74) must NOT be double-counted alongside structured overtimeRecords ($35.00)
  const calc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 23,
      [PAYROLL_KEYS.OVERTIME_DAYS]: 4,
      [PAYROLL_KEYS.OVERTIME_PAY]: 121.74,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 50,
    },
    {
      changedKey: PAYROLL_KEYS.BASIC_SALARY,
      overtimeRecords,
      forceCalculateTotals: true,
    }
  );
  assert.equal(calc.overtimeRecordsTotal, 35);
  assert.equal(calc.totalOvertime, 35);
  assert.equal(calc.overtimePay, 35);
  assert.equal(calc.salaryFields[PAYROLL_KEYS.OVERTIME_PAY], 35);
  assert.equal(calc.totalAllowances, 50); // Performance Bonus only (Overtime tracked separately in totalOvertime)
  assert.equal(calc.grossSalary, 785); // 700 + 35 + 50
  assert.equal(calc.netSalary, 785);

  // Clean $ display helper removes USD suffix
  assert.equal(formatCurrencyDisplay(calc.netSalary), '$785.00');
  assert.ok(!formatCurrencyDisplay(calc.netSalary).includes('USD'));

  // Server save stores structured overtimeRecords, recomputes netSalary authoritatively, and logs audit diff
  let persistedRecord: PayrollRecord = {
    payrollRecordId: '2026-11_EMP888',
    employeeId: 'EMP888',
    payrollMonth: '2026-11',
    employeeName: 'Dara',
    position: 'Driver',
    telegramChatId: '542109876',
    netSalary: 750,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 50,
      [PAYROLL_KEYS.NET_SALARY]: 750,
    },
    overtimeRecords: [],
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  };
  const audits: string[] = [];

  const deps = {
    getExistingRecord: async () => persistedRecord,
    getEmployeeById: async () => null,
    saveRecord: async (rec: PayrollRecord) => {
      persistedRecord = rec;
      return true;
    },
    saveAuditLog: async (_a: string, details: string) => {
      audits.push(details);
      return true;
    },
  };

  const saved = await processPayrollRecordSave(
    {
      recordId: persistedRecord.payrollRecordId,
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      body: {
        salaryFields: persistedRecord.salaryFields,
        overtimeRecords,
      },
    },
    deps
  );

  assert.equal(saved.status, 200);
  assert.equal(saved.record?.overtimeRecords?.length, 2);
  assert.equal(saved.record?.netSalary, 785);
  assert.ok(audits[0].includes('+Overtime "ថែមម៉ោងពេលយប់ / Night OT"'));

  // Deleting an overtime entry updates total & CSV export cleanly
  const afterDelete = await processPayrollRecordSave(
    {
      recordId: persistedRecord.payrollRecordId,
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      body: {
        salaryFields: { ...saved.record!.salaryFields, [PAYROLL_KEYS.OVERTIME_PAY]: 15 },
        overtimeRecords: [overtimeRecords[0]],
      },
    },
    deps
  );
  assert.equal(afterDelete.status, 200);
  assert.equal(afterDelete.record?.overtimeRecords?.length, 1);
  assert.equal(afterDelete.record?.netSalary, 765);
  assert.ok(audits[1].includes('-Overtime "Weekend Shift"'));

  const csv = generatePayrollCSVString([afterDelete.record!]);
  assert.ok(csv.includes('Overtime Breakdown'));
  assert.ok(csv.includes('ថែមម៉ោងពេលយប់ / Night OT: 5 Hours x $3.00 = $15.00'));
  assert.ok(csv.includes('765.00'));
});

test('Attendance-based payroll calculates Daily Wage, Earned Basic Salary, and preserves historical leaveSummary untouched', async () => {
  // 1. Partial attendance (20/26 on $780): Daily Wage = $30, Earned Basic = $600 (never full $780)
  const partial = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 780,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 20,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 50,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 20,
      [PAYROLL_KEYS.ADVANCE_SALARY]: 100,
      [PAYROLL_KEYS.SALARY_TAX]: 30,
    },
    { changedKey: PAYROLL_KEYS.ACTUAL_ATTENDANCE, forceCalculateTotals: true }
  );
  assert.equal(partial.dailyWage, 30);
  assert.equal(partial.earnedBasicSalary, 600);
  assert.equal(partial.totalOvertime, 0);
  assert.equal(partial.totalAllowances, 50);
  assert.equal(partial.totalDeductions, 150); // 20 + 100 + 30
  assert.equal(partial.grossSalary, 650); // 600 + 50 (never subtracts deductions)
  assert.equal(partial.netSalary, 500); // 650 - 150
  assert.equal(partial.leaveSummary, undefined);

  // 2. Zero actual attendance (0/26 on $780): Earned Basic = $0
  const zeroAtt = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 780,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 0,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 40,
    },
    { forceCalculateTotals: true }
  );
  assert.equal(zeroAtt.dailyWage, 30);
  assert.equal(zeroAtt.earnedBasicSalary, 0);
  assert.equal(zeroAtt.grossSalary, 40);
  assert.equal(zeroAtt.netSalary, 40);

  // 3. Stale/forged Daily Wage is ignored — Daily Wage is always Basic Salary / Expected Attendance (1000 / 25 = 40)
  const autoRate = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 1000,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 25,
      [PAYROLL_KEYS.DAILY_WAGE]: 45,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 20,
    },
    { forceCalculateTotals: true }
  );
  assert.equal(autoRate.dailyWage, 40);
  assert.equal(autoRate.earnedBasicSalary, 800);
  assert.equal(autoRate.leaveDays, 5);
  assert.equal(autoRate.netSalary, 800);

  // 4. Historical payroll record with legacy leaveSummary: server save preserves leaveSummary untouched
  //    while computing salary purely from attendance (never adding leave days)
  const historicalRecord: PayrollRecord = {
    payrollRecordId: '2026-10_EMP777',
    employeeId: 'EMP777',
    payrollMonth: '2026-10',
    employeeName: 'Vanna Lim',
    position: 'Coordinator',
    telegramChatId: '542109876',
    netSalary: 780,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 780,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 20,
      [PAYROLL_KEYS.DAILY_WAGE]: 30,
    },
    leaveSummary: {
      approvedPaidAnnualDays: 6,
      approvedOtherPaidDays: 0,
      approvedUnpaidDays: 0,
      paidDays: 26,
      unpaidDays: 0,
      expectedAttendance: 26,
      actualAttendance: 20,
      dailyWageUsed: 30,
      monthlyBasicSalary: 780,
      earnedBasicSalary: 780,
      leaveIntegrationEnabled: true,
    },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-10-01T00:00:00.000Z',
    updatedDate: '2026-10-01T00:00:00.000Z',
  };

  let stored: PayrollRecord = historicalRecord;
  const res = await processPayrollRecordSave(
    {
      recordId: historicalRecord.payrollRecordId,
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      body: {
        salaryFields: historicalRecord.salaryFields,
      },
    },
    {
      getExistingRecord: async () => stored,
      saveRecord: async (rec) => {
        stored = rec;
        return true;
      },
      saveAuditLog: async () => true,
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.record?.netSalary, 600); // Pure attendance 20 * 30 = 600
  assert.deepEqual(res.record?.leaveSummary, historicalRecord.leaveSummary); // Historical field preserved untouched

  const tgText = formatTelegramSalaryDetails(res.record!);
  assert.ok(tgText.includes('Attendance: 20 / 26 days'));
  assert.ok(tgText.includes('Earned Basic Salary: $600.00'));
  assert.equal(/[\u1780-\u17FF]/.test(tgText), false);
  assert.equal(tgText.includes('Approved Paid Annual Leave'), false);
  assert.equal(tgText.includes('Paid Days'), false);
});

test('Full Section 6 Validation: unrounded daily rate earned basic ($19.23), overtime ($21), custom allowance ($10), gross ($50.23), full deductions ($34), net ($16.23), Telegram & CSV sync', () => {
  const overtimeRecords: OvertimeRecord[] = [
    {
      id: 'ot_hr',
      type: 'Overtime – Hour',
      unit: 'hour',
      quantity: 3,
      rate: 4,
      total: 12,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
    {
      id: 'ot_day',
      type: 'Overtime – Day',
      unit: 'day',
      quantity: 1,
      rate: 9,
      total: 9,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];
  const customAllowances: CustomSalaryItem[] = [
    {
      id: 'ca_1',
      label: 'ប្រាក់ឧបត្ថម្ភអាហារ / Meal Support',
      amount: 10,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];
  const customDeductions: CustomSalaryItem[] = [
    {
      id: 'cd_1',
      label: 'ការកាត់ប្រាក់ផ្សេងៗ / Custom Deduction',
      amount: 10,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];

  // Include derived DAILY_WAGE: 3.85 as happens when UI auto-fills rounded Daily Wage
  const calc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 5,
      [PAYROLL_KEYS.DAILY_WAGE]: 3.85,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: 2,
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: 3,
      [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 3,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 1,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 1,
      [PAYROLL_KEYS.ADVANCE_SALARY]: 6,
      [PAYROLL_KEYS.SALARY_TAX]: 8,
    },
    {
      overtimeRecords,
      customAllowances,
      customDeductions,
      forceCalculateTotals: true,
    }
  );

  // Unrounded internal daily rate: (100 / 26) * 5 = 19.230769... -> $19.23 (NOT 3.85 * 5 = $19.25)
  assert.equal(calc.dailyWage, 3.85);
  assert.equal(calc.earnedBasicSalary, 19.23);
  assert.equal(calc.totalOvertime, 21);
  assert.equal(calc.totalAllowances, 10);
  assert.equal(calc.grossSalary, 50.23);
  assert.equal(calc.totalDeductions, 34);
  assert.equal(calc.netSalary, 16.23);

  // Immediate recalculation when editing an earning or deduction
  const edited = calculatePayrollBreakdown(
    {
      ...calc.salaryFields,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: 5, // +3 deduction
    },
    {
      overtimeRecords,
      customAllowances: [
        ...customAllowances,
        {
          id: 'ca_2',
          label: 'Bonus',
          amount: 5,
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      customDeductions,
      forceCalculateTotals: true,
    }
  );
  assert.equal(edited.totalAllowances, 15);
  assert.equal(edited.grossSalary, 55.23);
  assert.equal(edited.totalDeductions, 37);
  assert.equal(edited.netSalary, 18.23);

  // Telegram and CSV outputs match centralized calculation results identically
  const fullRecord: PayrollRecord = {
    payrollRecordId: '2026-11_EMP999',
    employeeId: 'EMP999',
    payrollMonth: '2026-11',
    employeeName: 'Dara Sok',
    position: 'Operations',
    telegramChatId: '542109876',
    netSalary: calc.netSalary,
    salaryFields: calc.salaryFields,
    overtimeRecords,
    customAllowances,
    customDeductions,
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  };

  const tg = formatTelegramSalaryDetails(fullRecord);
  assert.equal(tg.includes('៖'), false);
  assert.ok(tg.includes('Attendance: 5 / 26 days'));
  assert.ok(tg.includes('Earned Basic Salary: $19.23'));
  assert.ok(!tg.includes('3 Hours × $4.00 = $12.00'));
  assert.ok(!tg.includes('1 Day × $9.00 = $9.00'));
  assert.ok(!tg.includes('Overtime – Hour'));
  assert.ok(!tg.includes('Overtime – Day'));
  assert.ok(tg.includes('Overtime: $21.00'));
  // Allowances display total only (individual allowance name hidden)
  assert.ok(!tg.includes('ប្រាក់ឧបត្ថម្ភអាហារ / Meal Support'));
  assert.ok(tg.includes('Allowances: $10.00'));
  assert.ok(tg.includes('Advance Salary: $6.00'));
  assert.ok(tg.includes('Salary Tax: $8.00'));
  assert.ok(tg.includes('ការកាត់ប្រាក់ផ្សេងៗ / Custom Deduction: $10.00'));
  assert.ok(tg.includes('<b>Total Deductions: $34.00</b>'));
  assert.ok(tg.includes('Total Earnings: $50.23'));
  assert.ok(tg.includes('Total Deductions: -$34.00'));
  assert.ok(tg.includes('<b>Net Salary: $16.23</b>'));
  assert.ok(!tg.includes('USD'));

  const csv = generatePayrollCSVString([fullRecord]);
  assert.ok(csv.includes('Total Overtime (USD)'));
  assert.ok(csv.includes('16.23'));
  assert.ok(csv.includes('50.23'));
  assert.ok(csv.includes(',34,'));
  assert.ok(csv.includes('21.00'));
});

test('Total Earnings calculation consistency: Earned Basic ($3.85) + Total Overtime ($25) + Total Allowances ($10) = $38.85 minus Total Deductions ($16) = $22.85', () => {
  const overtimeRecords: OvertimeRecord[] = [
    {
      id: 'ot_1',
      type: 'Regular Overtime',
      unit: 'hour',
      quantity: 5,
      rate: 5,
      total: 25,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];
  const customAllowances: CustomSalaryItem[] = [
    {
      id: 'ca_1',
      label: 'Meal Support',
      amount: 10,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];
  const customDeductions: CustomSalaryItem[] = [
    {
      id: 'cd_1',
      label: 'Uniform',
      amount: 6,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];

  const calc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 1,
      [PAYROLL_KEYS.HOLIDAY_PAY]: null,
      [PAYROLL_KEYS.OTHER_ALLOWANCES]: '',
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: null,
      [PAYROLL_KEYS.SALARY_TAX]: 10,
    },
    {
      overtimeRecords,
      customAllowances,
      customDeductions,
      forceCalculateTotals: true,
    }
  );

  assert.equal(calc.earnedBasicSalary, 3.85);
  assert.equal(calc.totalOvertime, 25);
  assert.equal(calc.totalAllowances, 10);
  assert.equal(calc.totalEarnings, 38.85);
  assert.equal(calc.grossSalary, 38.85);
  assert.equal(calc.totalDeductions, 16);
  assert.equal(calc.netSalary, 22.85);
});

test('Section 2C & Section 5 validation: add/edit/delete overtime, allowances, deductions update Total Earnings, Total Deductions ($34.00), and Net Salary without double counting', () => {
  const baseFields = {
    [PAYROLL_KEYS.BASIC_SALARY]: 100,
    [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
    [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 1,
    [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: 2,
    [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: 3,
    [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 3,
    [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 1,
    [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 1,
    [PAYROLL_KEYS.ADVANCE_SALARY]: 6,
    [PAYROLL_KEYS.SALARY_TAX]: 8,
    [PAYROLL_KEYS.HOLIDAY_PAY]: null,
    [PAYROLL_KEYS.OTHER_ALLOWANCES]: '',
  };

  const ot1: OvertimeRecord = {
    id: 'ot_1',
    type: 'Overtime',
    unit: 'hour',
    quantity: 5,
    rate: 5,
    total: 25,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
  const allow1: CustomSalaryItem = {
    id: 'ca_1',
    label: 'Meal Support',
    amount: 10,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
  const deduct1: CustomSalaryItem = {
    id: 'cd_1',
    label: 'ការកាត់ប្រាក់ផ្សេងៗ / Custom Deduction',
    amount: 10,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };

  // Full deductions example ($2+$3+$3+$1+$1+$6+$8+$10 = $34.00)
  const initial = calculatePayrollBreakdown(baseFields, {
    overtimeRecords: [ot1],
    customAllowances: [allow1],
    customDeductions: [deduct1],
    forceCalculateTotals: true,
  });
  assert.equal(initial.earnedBasicSalary, 3.85);
  assert.equal(initial.totalOvertime, 25);
  assert.equal(initial.totalAllowances, 10);
  assert.equal(initial.totalEarnings, 38.85);
  assert.equal(initial.totalDeductions, 34);
  assert.equal(initial.netSalary, 4.85);

  // 1. Add overtime item (+10) -> Total Earnings 48.85, Net Salary 14.85
  const withAddedOt = calculatePayrollBreakdown(baseFields, {
    overtimeRecords: [
      ot1,
      { ...ot1, id: 'ot_2', quantity: 2, rate: 5, total: 10 },
    ],
    customAllowances: [allow1],
    customDeductions: [deduct1],
    forceCalculateTotals: true,
  });
  assert.equal(withAddedOt.totalOvertime, 35);
  assert.equal(withAddedOt.totalEarnings, 48.85);
  assert.equal(withAddedOt.netSalary, 14.85);

  // 2. Edit allowance (10 -> 15) -> Total Earnings 53.85, Net Salary 19.85
  const withEditedAllow = calculatePayrollBreakdown(baseFields, {
    overtimeRecords: withAddedOt.overtimeRecords,
    customAllowances: [{ ...allow1, amount: 15 }],
    customDeductions: [deduct1],
    forceCalculateTotals: true,
  });
  assert.equal(withEditedAllow.totalAllowances, 15);
  assert.equal(withEditedAllow.totalEarnings, 53.85);
  assert.equal(withEditedAllow.netSalary, 19.85);

  // 3. Delete allowance -> Total Allowances 0, Total Earnings 38.85, Net Salary 4.85
  const withDeletedAllow = calculatePayrollBreakdown(baseFields, {
    overtimeRecords: withAddedOt.overtimeRecords,
    customAllowances: [],
    customDeductions: [deduct1],
    forceCalculateTotals: true,
  });
  assert.equal(withDeletedAllow.totalAllowances, 0);
  assert.equal(withDeletedAllow.totalEarnings, 38.85);
  assert.equal(withDeletedAllow.netSalary, 4.85);

  // 4. Add custom deduction (+5) -> Total Deductions 39, Net Salary -0.15
  const deduct2: CustomSalaryItem = {
    id: 'cd_2',
    label: 'ID Card Replacement',
    amount: 5,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
  const withAddedDed = calculatePayrollBreakdown(baseFields, {
    overtimeRecords: withAddedOt.overtimeRecords,
    customAllowances: [],
    customDeductions: [deduct1, deduct2],
    forceCalculateTotals: true,
  });
  assert.equal(withAddedDed.totalDeductions, 39);
  assert.equal(withAddedDed.netSalary, -0.15);

  // 5. Edit deduction (5 -> 2) -> Total Deductions 36, Net Salary 2.85
  const withEditedDed = calculatePayrollBreakdown(baseFields, {
    overtimeRecords: withAddedOt.overtimeRecords,
    customAllowances: [],
    customDeductions: [deduct1, { ...deduct2, amount: 2 }],
    forceCalculateTotals: true,
  });
  assert.equal(withEditedDed.totalDeductions, 36);
  assert.equal(withEditedDed.netSalary, 2.85);

  // 6. Delete deduction -> Total Deductions 24, Net Salary 14.85
  const withDeletedDed = calculatePayrollBreakdown(baseFields, {
    overtimeRecords: withAddedOt.overtimeRecords,
    customAllowances: [],
    customDeductions: [],
    forceCalculateTotals: true,
  });
  assert.equal(withDeletedDed.totalDeductions, 24);
  assert.equal(withDeletedDed.netSalary, 14.85);
});

test('Section 15 Attendance Matrix: $100 over 26 expected days (26, 20, 16, 25 actual) with full-precision daily rate and no double deduction', () => {
  const cases = [
    { actual: 26, expectedEarned: 100.0, expectedLeave: 0 },
    { actual: 20, expectedEarned: 76.92, expectedLeave: 6 },
    { actual: 16, expectedEarned: 61.54, expectedLeave: 10 },
    { actual: 25, expectedEarned: 96.15, expectedLeave: 1 },
  ];

  for (const c of cases) {
    const res = calculatePayrollBreakdown(
      {
        [PAYROLL_KEYS.BASIC_SALARY]: 100,
        [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
        [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: c.actual,
      },
      { forceCalculateTotals: true }
    );
    assert.equal(res.calculationBlocked, false);
    assert.equal(res.dailyWage, 3.85);
    assert.ok(Math.abs((res.exactDailyWage ?? 0) - 100 / 26) < 1e-10);
    assert.equal(res.earnedBasicSalary, c.expectedEarned);
    assert.equal(res.leaveDays, c.expectedLeave);
    assert.equal(res.totalDeductions, 0, 'Unpaid leave must never be double-deducted');
    assert.equal(res.totalIncome, c.expectedEarned);
    assert.equal(res.netSalary, c.expectedEarned);
  }
});

test('Section 15 Validation Blocking: Expected Attendance = 0 and Actual Attendance > Expected Attendance are blocked in calculator and server save', async () => {
  // 1. Expected Attendance = 0, Actual = 0 -> blocked
  assert.equal(validateAttendanceValues(0, 0).valid, false);
  const zeroExpected = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 0,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 0,
    },
    { forceCalculateTotals: true }
  );
  assert.equal(zeroExpected.calculationBlocked, true);
  assert.ok(zeroExpected.calculationBlockReason?.includes('Expected Attendance'));
  assert.equal(zeroExpected.earnedBasicSalary, null);
  assert.equal(zeroExpected.dailyWage, null);

  // 2. Actual Attendance > Expected Attendance -> blocked
  assert.equal(validateAttendanceValues(26, 27).valid, false);
  const actualExceeds = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 27,
    },
    { forceCalculateTotals: true }
  );
  assert.equal(actualExceeds.calculationBlocked, true);
  assert.ok(actualExceeds.calculationBlockReason?.includes('cannot exceed Expected Attendance'));

  // 3. Server-side processPayrollRecordSave rejects both with HTTP 400
  const baseRec: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_VAL',
    employeeId: 'EMP_VAL',
    payrollMonth: '2026-11',
    employeeName: 'Sokha Test',
    position: 'Staff',
    telegramChatId: '542109876',
    netSalary: 100,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };
  const deps = {
    getExistingRecord: async () => baseRec,
    saveRecord: async () => true,
    saveAuditLog: async () => true,
  };

  const zeroResp = await processPayrollRecordSave(
    {
      recordId: baseRec.payrollRecordId,
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      body: {
        salaryFields: {
          [PAYROLL_KEYS.BASIC_SALARY]: 100,
          [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 0,
          [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 0,
        },
      },
    },
    deps
  );
  assert.equal(zeroResp.status, 400);
  assert.equal(zeroResp.ok, false);

  const exceedResp = await processPayrollRecordSave(
    {
      recordId: baseRec.payrollRecordId,
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      body: {
        salaryFields: {
          [PAYROLL_KEYS.BASIC_SALARY]: 100,
          [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
          [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 28,
        },
      },
    },
    deps
  );
  assert.equal(exceedResp.status, 400);
  assert.equal(exceedResp.ok, false);
});

test('Section 15 End-to-End Calculation & Telegram Consistency: multiple OT/allowances/deductions, zero items hidden, ABA masking, English colons, and recalculation on attendance change', () => {
  assert.equal(maskAbaAccountNumber('001233434'), '******3434');
  assert.equal(maskAbaAccountNumber('001 233 434'), '******3434');
  assert.equal(maskAbaAccountNumber(''), null);
  assert.equal(maskAbaAccountNumber('12'), '******');

  const otItems: OvertimeRecord[] = [
    { id: 'ot_1', type: 'Weekday Night OT', unit: 'hour', quantity: 5, rate: 4, total: 20, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
    { id: 'ot_2', type: 'Sunday Shift', unit: 'day', quantity: 1, rate: 20, total: 20, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
  ];
  const allowanceItems: CustomSalaryItem[] = [
    { id: 'al_1', label: 'Meal Allowance', amount: 12, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
    { id: 'al_2', label: 'Transport Support', amount: 8, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
    { id: 'al_3', label: 'Zero Bonus', amount: 0, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
  ];
  const deductionItems: CustomSalaryItem[] = [
    { id: 'dd_1', label: 'Tax', amount: 10, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
    { id: 'dd_2', label: 'បសស', amount: 6, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
    { id: 'dd_3', label: 'Late Deduction', amount: 5, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
    { id: 'dd_4', label: 'Zero Deduction', amount: 0, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
  ];

  const calc20 = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 20,
      [PAYROLL_KEYS.ABA_ACCOUNT]: '001233434',
      [PAYROLL_KEYS.ABA_NAME]: 'DARA SOK',
    },
    {
      overtimeRecords: otItems,
      customAllowances: allowanceItems,
      customDeductions: deductionItems,
      forceCalculateTotals: true,
    }
  );

  // Earned Basic: $76.92 + OT: $40.00 + Allowances: $20.00 = Total Income: $136.92; Deductions: $21.00; Net: $115.92
  assert.equal(calc20.earnedBasicSalary, 76.92);
  assert.equal(calc20.leaveDays, 6);
  assert.equal(calc20.totalOvertime, 40.0);
  assert.equal(calc20.totalAllowances, 20.0);
  assert.equal(calc20.totalIncome, 136.92);
  assert.equal(calc20.totalDeductions, 21.0);
  assert.equal(calc20.netSalary, 115.92);

  const rec: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_E2E',
    employeeId: 'EMP_E2E',
    payrollMonth: '2026-11',
    employeeName: 'Dara Sok',
    position: 'Operations',
    telegramChatId: '542109876',
    netSalary: calc20.netSalary,
    salaryFields: calc20.salaryFields,
    overtimeRecords: calc20.overtimeRecords,
    customAllowances: calc20.customAllowances,
    customDeductions: calc20.customDeductions,
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };

  const summaryMsg = formatTelegramSalaryNotification(rec);
  const detailMsg = formatTelegramSalaryDetails(rec);

  // Zero Khmer colons anywhere
  assert.equal(summaryMsg.includes('៖'), false);
  assert.equal(detailMsg.includes('៖'), false);

  // Consistent Net Salary across Summary, Details, and CMS
  assert.ok(summaryMsg.includes('$115.92'));
  assert.ok(detailMsg.includes('<b>Net Salary: $115.92</b>'));

  // Masked ABA Account
  assert.ok(detailMsg.includes('ABA Account: <code>******3434</code>'));
  assert.ok(!detailMsg.includes('001233434'));

  // Combined attendance + Earned Basic Salary (no Daily Wage)
  assert.ok(detailMsg.includes('Attendance: 20 / 26 days'));
  assert.ok(detailMsg.includes('Earned Basic Salary: $76.92'));
  assert.ok(!detailMsg.includes('$3.85'));
  assert.ok(!detailMsg.includes('3.8462'));

  // Total Overtime only (no individual OT items, hours, days, rates)
  assert.ok(detailMsg.includes('Overtime: $40.00'));
  assert.ok(!detailMsg.includes('Weekday Night OT'));
  assert.ok(!detailMsg.includes('Sunday Shift'));

  // Total Allowances only (no individual allowance items)
  assert.ok(detailMsg.includes('Allowances: $20.00'));
  assert.ok(!detailMsg.includes('Meal Allowance'));
  assert.ok(!detailMsg.includes('Transport Support'));
  assert.ok(!detailMsg.includes('Zero Bonus'));

  // Itemized non-zero deductions + Total Deductions (zero deduction hidden)
  assert.ok(detailMsg.includes('• Tax: $10.00'));
  assert.ok(detailMsg.includes('• Social Security (NSSF): $6.00'));
  assert.ok(detailMsg.includes('• Late Deduction: $5.00'));
  assert.ok(!detailMsg.includes('Zero Deduction'));
  assert.ok(detailMsg.includes('<b>Total Deductions: $21.00</b>'));

  // Attendance change immediately recalculates all totals & Telegram output
  const calc25 = calculatePayrollBreakdown(
    {
      ...calc20.salaryFields,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 25,
    },
    {
      changedKey: PAYROLL_KEYS.ACTUAL_ATTENDANCE,
      overtimeRecords: otItems,
      customAllowances: allowanceItems,
      customDeductions: deductionItems,
      forceCalculateTotals: true,
    }
  );
  assert.equal(calc25.earnedBasicSalary, 96.15);
  assert.equal(calc25.leaveDays, 1);
  assert.equal(calc25.totalIncome, 156.15);
  assert.equal(calc25.netSalary, 135.15);

  const rec25: PayrollRecord = { ...rec, salaryFields: calc25.salaryFields, netSalary: calc25.netSalary };
  const detail25 = formatTelegramSalaryDetails(rec25);
  assert.ok(detail25.includes('Attendance: 25 / 26 days'));
  assert.ok(detail25.includes('Earned Basic Salary: $96.15'));
  assert.ok(detail25.includes('<b>Net Salary: $135.15</b>'));
});

test('Section 14 & 15 Confirmed and Locked Record Protection during batch Excel import', () => {
  const existingConfirmed: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_CONF',
    employeeId: 'EMP_CONF',
    payrollMonth: '2026-11',
    employeeName: 'Confirmed Staff',
    position: 'Accountant',
    telegramChatId: '111222333',
    netSalary: 900,
    salaryFields: { [PAYROLL_KEYS.BASIC_SALARY]: 900 },
    messageStatus: 'sent',
    confirmationStatus: 'confirmed',
    confirmedAt: '2026-11-15T10:00:00.000Z',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-15',
  };
  const existingLocked: PayrollRecord = {
    ...existingConfirmed,
    payrollRecordId: '2026-11_EMP_LOCK',
    employeeId: 'EMP_LOCK',
    employeeName: 'Locked Staff',
    netSalary: 850,
    confirmationStatus: 'locked',
  };
  const existingPending: PayrollRecord = {
    ...existingConfirmed,
    payrollRecordId: '2026-11_EMP_PEND',
    employeeId: 'EMP_PEND',
    employeeName: 'Pending Staff',
    netSalary: 500,
    confirmationStatus: 'pending',
    confirmedAt: undefined,
  };

  const incoming: PayrollRecord[] = [
    { ...existingConfirmed, netSalary: 111, confirmationStatus: 'pending' },
    { ...existingLocked, netSalary: 222, confirmationStatus: 'pending' },
    { ...existingPending, netSalary: 600, confirmationStatus: 'pending' },
  ];

  const merged = mergeImportedPayrollRecords(
    [existingConfirmed, existingLocked, existingPending],
    incoming
  );

  assert.deepEqual(merged.skippedLockedIds, ['2026-11_EMP_CONF', '2026-11_EMP_LOCK']);
  assert.equal(merged.recordsToWrite.length, 1);
  assert.equal(merged.recordsToWrite[0].employeeId, 'EMP_PEND');
  assert.equal(merged.recordsToWrite[0].netSalary, 600);

  const byId = new Map(merged.mergedRecords.map((r) => [r.payrollRecordId, r]));
  assert.equal(byId.get('2026-11_EMP_CONF')?.netSalary, 900);
  assert.equal(byId.get('2026-11_EMP_CONF')?.confirmationStatus, 'confirmed');
  assert.equal(byId.get('2026-11_EMP_LOCK')?.netSalary, 850);
  assert.equal(byId.get('2026-11_EMP_LOCK')?.confirmationStatus, 'locked');
  assert.equal(byId.get('2026-11_EMP_PEND')?.netSalary, 600);
});

test('Half-Day Leave Support: 0.5-day increments (26, 25.5, 25, 24.5), unpaid calculation, validation, and Telegram display', () => {
  // 1. Half-day attendance matrix on $100 Basic Salary / 26 Expected Days
  const matrix: Array<{ actual: number; expectedLeave: number; expectedEarned: number }> = [
    { actual: 26, expectedLeave: 0, expectedEarned: 100.0 },
    { actual: 25.5, expectedLeave: 0.5, expectedEarned: 98.08 },
    { actual: 25, expectedLeave: 1, expectedEarned: 96.15 },
    { actual: 24.5, expectedLeave: 1.5, expectedEarned: 94.23 },
  ];

  for (const row of matrix) {
    const calc = calculatePayrollBreakdown(
      {
        [PAYROLL_KEYS.BASIC_SALARY]: 100,
        [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
        [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: row.actual,
      },
      { forceCalculateTotals: true }
    );
    assert.equal(calc.calculationBlocked, false, `Actual ${row.actual} should be valid`);
    assert.equal(calc.leaveDays, row.expectedLeave);
    assert.equal(calc.unpaidDays, row.expectedLeave);
    assert.equal(calc.earnedBasicSalary, row.expectedEarned);
    assert.equal(calc.totalIncome, row.expectedEarned);
    assert.equal(calc.totalDeductions, 0);
    assert.equal(calc.netSalary, row.expectedEarned);
  }

  // 2. Half-day attendance combined with OT, Allowances, and Deductions (full precision, no double deduction)
  const calcHalfDayCombo = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 520,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 25.5,
    },
    {
      overtimeRecords: [
        {
          id: 'ot_h1',
          type: 'Weekend OT',
          unit: 'hour',
          quantity: 2,
          rate: 10,
          total: 20,
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      customAllowances: [
        {
          id: 'al_h1',
          label: 'Meal',
          amount: 15,
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      customDeductions: [
        {
          id: 'dd_h1',
          label: 'Tax',
          amount: 10,
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      forceCalculateTotals: true,
    }
  );
  // Daily wage = 520 / 26 = 20.00; Earned Basic = 20 * 25.5 = 510.00; Leave = 0.5 unpaid
  // Total Income = 510 + 20 + 15 = 545.00; Net Salary = 545 - 10 = 535.00
  assert.equal(calcHalfDayCombo.dailyWage, 20);
  assert.equal(calcHalfDayCombo.leaveDays, 0.5);
  assert.equal(calcHalfDayCombo.earnedBasicSalary, 510);
  assert.equal(calcHalfDayCombo.totalIncome, 545);
  assert.equal(calcHalfDayCombo.totalDeductions, 10);
  assert.equal(calcHalfDayCombo.netSalary, 535);

  // 3. Telegram displays "25.5 / 26 ថ្ងៃ" cleanly without individual half-day leave records
  const halfDayRec: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_HALF',
    employeeId: 'EMP_HALF',
    payrollMonth: '2026-11',
    employeeName: 'Sovann Dara',
    position: 'Operations',
    telegramChatId: '555666777',
    netSalary: calcHalfDayCombo.netSalary,
    salaryFields: {
      ...calcHalfDayCombo.salaryFields,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: '26.0',
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: '25.50',
      [PAYROLL_KEYS.ABA_ACCOUNT]: '000123456789',
    },
    overtimeRecords: calcHalfDayCombo.overtimeRecords,
    customAllowances: calcHalfDayCombo.customAllowances,
    customDeductions: calcHalfDayCombo.customDeductions,
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };
  const tgHalfDay = formatTelegramSalaryDetails(halfDayRec);
  assert.ok(tgHalfDay.includes('• Attendance: 25.5 / 26 days'));
  assert.ok(tgHalfDay.includes('• Earned Basic Salary: $510.00'));
  assert.ok(tgHalfDay.includes('<b>Net Salary: $535.00</b>'));
  assert.equal(tgHalfDay.includes('25.50'), false);
  assert.equal(tgHalfDay.includes('26.0'), false);
  assert.equal(tgHalfDay.includes('Half-Day'), false);
  assert.equal(/[\u1780-\u17FF]/.test(tgHalfDay), false);

  // 4. Validation rejects negative attendance, > Expected Attendance, and non-0.5 increments
  assert.equal(validateAttendanceValues(26, -0.5).valid, false);
  assert.equal(validateAttendanceValues(26, 26.5).valid, false);
  assert.equal(validateAttendanceValues(26, 25.3).valid, false);
  assert.equal(validateAttendanceValues(26.25, 25).valid, false);
  assert.equal(validateAttendanceValues(26, 25.5).valid, true);
  assert.equal(validateAttendanceValues(26, 0).valid, true);

  assert.equal(
    validateEditableFieldInput('25.5', 'Actual Attendance', { stepHalfDay: true }).valid,
    true
  );
  assert.equal(
    validateEditableFieldInput('24.5', 'Actual Attendance', { stepHalfDay: true }).valid,
    true
  );
  assert.equal(
    validateEditableFieldInput('25.3', 'Actual Attendance', { stepHalfDay: true }).valid,
    false
  );
  assert.equal(
    validateEditableFieldInput('-0.5', 'Actual Attendance', { stepHalfDay: true }).valid,
    false
  );
});




