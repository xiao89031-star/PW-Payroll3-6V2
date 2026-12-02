import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAnnualLeaveEntitlement,
  evaluateLeaveRequestBalance,
  buildLeaveExpirationPreview,
  aggregateEmployeeLeaveDaysForMonth,
} from './leaveCalculator';
import {
  calculatePayrollBreakdown,
  PAYROLL_KEYS,
} from './payrollCalculator';
import { formatTelegramSalaryDetails } from './telegramHelpers';
import { generatePayrollCSVString } from './excelParser';
import {
  hasLeavePermission,
  processAssignEmployeePolicy,
  processSaveLeavePolicy,
  processReviewLeaveRequest,
  processConfirmYearEndExpiration,
  LeaveEngineDeps,
} from '../../server';
import {
  AnnualLeavePolicy,
  Employee,
  EmployeeLeaveBalance,
  LeaveBalanceTransaction,
  LeaveExpirationRun,
  LeavePolicyChangeLog,
  LeaveRequest,
  PayrollRecord,
} from '../types';

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp_E001',
    employeeId: 'E001',
    employeeName: 'Sokha Meng',
    position: 'Operations',
    department: 'Operations',
    telegramUsername: '@sokha',
    telegramChatId: '542109876',
    abaAccount: '00112233',
    abaAccountName: 'SOKHA MENG',
    status: 'active',
    employmentStartDate: '2024-01-01',
    annualLeavePolicyId: 'pol_ops_15',
    annualLeavePolicyName: 'Ops Policy 15d',
    createdDate: '2024-01-01T00:00:00.000Z',
    updatedDate: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makePolicy(overrides: Partial<AnnualLeavePolicy> = {}): AnnualLeavePolicy {
  return {
    id: 'pol_ops_15',
    policyId: 'pol_ops_15',
    policyName: 'Ops Policy 15d',
    annualEntitlementDays: 15,
    accrualMethod: 'annual_allocation',
    accrualFrequency: 'yearly',
    eligibilityStartRule: 'hire_date',
    waitingPeriodDays: 0,
    waitingPeriodMonths: 0,
    leaveYearStartMonth: 1,
    leaveYearStartDay: 1,
    prorationRule: 'calendar_days',
    roundingRule: 'nearest_half',
    allowCarryForward: false,
    effectiveDate: '2026-01-01',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'admin@test.com',
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'admin@test.com',
    ...overrides,
  };
}

// Scenario 1: Mid-year joiner proration calculation
test('1. Mid-year joiner proration calculation (calendar_days and monthly_prorate)', () => {
  const emp = makeEmployee({ employmentStartDate: '2026-07-01' });
  const calPolicy = makePolicy({
    annualEntitlementDays: 12,
    prorationRule: 'calendar_days',
    roundingRule: 'nearest_half',
  });
  const resCal = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: calPolicy,
    asOfDate: '2026-12-31',
  });
  // Jul 1 to Dec 31 = 184 / 365 * 12 = 6.049 -> nearest_half = 6
  assert.equal(resCal.earnedLeave, 6);
  assert.equal(resCal.remainingBalance, 6);

  const monthPolicy = makePolicy({
    annualEntitlementDays: 15,
    prorationRule: 'monthly_prorate',
    roundingRule: 'nearest_half',
  });
  const resMonth = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: monthPolicy,
    asOfDate: '2026-12-31',
  });
  // 6 months remaining / 12 * 15 = 7.5 days
  assert.equal(resMonth.earnedLeave, 7.5);
});

// Scenario 2: Full-year entitlement calculation (including tenure rules, no hardcoded 18d default)
test('2. Full-year entitlement respects HR policy and tenure tiers without 18-day hardcoding', () => {
  const junior = makeEmployee({ employmentStartDate: '2025-01-10' });
  const senior = makeEmployee({ employeeId: 'E002', employmentStartDate: '2021-01-10' });
  const policy = makePolicy({
    annualEntitlementDays: 14,
    tenureRules: [
      { minYears: 0, maxYears: 3, entitlementDays: 14 },
      { minYears: 3, entitlementDays: 21 },
    ],
  });

  const juniorRes = calculateAnnualLeaveEntitlement({
    employee: junior,
    policy,
    asOfDate: '2026-12-31',
  });
  const seniorRes = calculateAnnualLeaveEntitlement({
    employee: senior,
    policy,
    asOfDate: '2026-12-31',
  });

  assert.equal(juniorRes.earnedLeave, 14);
  assert.equal(seniorRes.earnedLeave, 21);

  // Missing start date -> never invents 18 days
  const unconfigured = makeEmployee({ employmentStartDate: undefined });
  const unconfRes = calculateAnnualLeaveEntitlement({
    employee: unconfigured,
    policy,
    asOfDate: '2026-12-31',
  });
  assert.equal(unconfRes.isConfigured, false);
  assert.equal(unconfRes.earnedLeave, 0);
  assert.match(unconfRes.warning || '', /Missing Employment Start Date/i);
});

// Scenario 3: Monthly accrual behavior
test('3. Monthly accrual behavior unlocks only completed months up to asOfDate', () => {
  const emp = makeEmployee({ employmentStartDate: '2024-01-01' });
  const policy = makePolicy({
    annualEntitlementDays: 12,
    accrualMethod: 'monthly_accrual',
    accrualFrequency: 'monthly',
    roundingRule: 'none',
  });

  const q1End = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy,
    asOfDate: '2026-03-31',
  });
  const midYr = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy,
    asOfDate: '2026-07-15',
  });

  assert.equal(q1End.earnedLeave, 3); // Jan, Feb, Mar
  assert.equal(midYr.earnedLeave, 6); // Jan–Jun completed; Jul not yet complete on Jul 15
});

// Scenario 4: Annual allocation & custom schedule behavior
test('4. Annual allocation and custom milestone schedule unlock properly', () => {
  const emp = makeEmployee({ employmentStartDate: '2024-01-01' });
  const annualPol = makePolicy({
    annualEntitlementDays: 16,
    accrualMethod: 'annual_allocation',
  });
  const earlyRes = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: annualPol,
    asOfDate: '2026-01-05',
  });
  assert.equal(earlyRes.earnedLeave, 16);

  const customPol = makePolicy({
    annualEntitlementDays: 16,
    accrualMethod: 'custom_schedule',
    customSchedule: [
      { month: 1, day: 1, fraction: 0.25 },
      { month: 4, day: 1, fraction: 0.25 },
      { month: 7, day: 1, fraction: 0.5 },
    ],
  });
  const febRes = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: customPol,
    asOfDate: '2026-02-15',
  });
  const augRes = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: customPol,
    asOfDate: '2026-08-01',
  });
  assert.equal(febRes.earnedLeave, 4);
  assert.equal(augRes.earnedLeave, 16);
});

// Scenario 5: Waiting period eligibility before/after eligibility date
test('5. Waiting period blocks accrual before eligibility date and grants once eligible', () => {
  const emp = makeEmployee({ employmentStartDate: '2026-01-01' });
  const policy = makePolicy({
    annualEntitlementDays: 12,
    accrualMethod: 'annual_allocation',
    eligibilityStartRule: 'after_waiting_period',
    waitingPeriodMonths: 3,
    prorationRule: 'none',
  });

  const duringWait = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy,
    asOfDate: '2026-03-31',
  });
  assert.equal(duringWait.isWithinWaitingPeriod, true);
  assert.equal(duringWait.earnedLeave, 0);

  const afterWait = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy,
    asOfDate: '2026-04-01',
  });
  assert.equal(afterWait.isWithinWaitingPeriod, false);
  assert.equal(afterWait.earnedLeave, 12);
});

// Scenario 6: Rounding rules
test('6. Rounding rules produce exact configured half-day and whole-day outputs', () => {
  const emp = makeEmployee({ employmentStartDate: '2026-05-01' });
  // May 1 to Dec 31 = 245 / 365 * 14 = 9.397
  const makeProrated = (roundingRule: AnnualLeavePolicy['roundingRule']) =>
    calculateAnnualLeaveEntitlement({
      employee: emp,
      policy: makePolicy({
        annualEntitlementDays: 14,
        prorationRule: 'calendar_days',
        roundingRule,
      }),
      asOfDate: '2026-12-31',
    }).earnedLeave;

  assert.equal(makeProrated('nearest_half'), 9.5);
  assert.equal(makeProrated('floor_half'), 9);
  assert.equal(makeProrated('ceil_half'), 9.5);
  assert.equal(makeProrated('nearest_whole'), 9);
  assert.equal(makeProrated('floor_whole'), 9);
  assert.equal(makeProrated('none'), 9.4);
});

// Scenario 7: Mid-year policy change preserving prior earned history
test('7. Mid-year policy change combines prorated windows from prior & new policies while preserving change logs', () => {
  const emp = makeEmployee({
    employmentStartDate: '2024-01-01',
    annualLeavePolicyId: 'pol_new_24',
  });
  const oldPol = makePolicy({
    policyId: 'pol_old_12',
    policyName: 'Old 12d Policy',
    annualEntitlementDays: 12,
    accrualMethod: 'annual_allocation',
  });
  const newPol = makePolicy({
    policyId: 'pol_new_24',
    policyName: 'New 24d Policy',
    annualEntitlementDays: 24,
    accrualMethod: 'annual_allocation',
  });
  const changeLogs: LeavePolicyChangeLog[] = [
    {
      id: 'chg_1',
      changeId: 'chg_1',
      employeeId: emp.employeeId,
      employeeName: emp.employeeName,
      previousPolicyId: 'pol_old_12',
      previousPolicyName: 'Old 12d Policy',
      newPolicyId: 'pol_new_24',
      newPolicyName: 'New 24d Policy',
      effectiveDate: '2026-07-02', // H1 (182d) @ 12d + H2 (183d) @ 24d ≈ 18.0 days (without carry-forward)
      reason: 'Promotion policy upgrade',
      changedBy: 'admin@test.com',
      changedAt: '2026-07-02T00:00:00.000Z',
    },
  ];

  const calc = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: newPol,
    asOfDate: '2026-12-31',
    policyChangeLogs: changeLogs,
    allPolicies: [oldPol, newPol],
  });
  // Strictly different from both full-year old (12) and full-year new (24)
  assert.ok(calc.earnedLeave > 12 && calc.earnedLeave < 24);
  assert.equal(calc.earnedLeave, 18);
});

// Scenarios 8, 9, 10: Year-end unused leave expiration, zero next-year opening balance, duplicate expiration atomic blocking
test('8-10. Year-end unused leave expiration preview & execution sets next year opening=0 and blocks duplicates', async () => {
  const emp = makeEmployee({ employeeId: 'E001', employeeName: 'LY Mi' });
  const pol = makePolicy();
  const bal2025: EmployeeLeaveBalance = {
    id: 'E001_2025',
    balanceId: 'E001_2025',
    employeeId: 'E001',
    employeeName: 'LY Mi',
    policyId: pol.policyId,
    policyName: pol.policyName,
    leaveYear: '2025',
    leaveYearStart: '2025-01-01',
    leaveYearEnd: '2025-12-31',
    openingBalance: 0,
    earnedLeave: 15,
    usedLeave: 11,
    approvedAdjustments: 0,
    expiredLeave: 0,
    remainingBalance: 4,
    isExpiredClosed: false,
    lastCalculatedAt: '2025-12-31T00:00:00.000Z',
    updatedAt: '2025-12-31T00:00:00.000Z',
  };

  const balStore = new Map<string, EmployeeLeaveBalance>([[bal2025.balanceId, bal2025]]);
  const txStore: LeaveBalanceTransaction[] = [];
  const runStore: LeaveExpirationRun[] = [];

  const preview = buildLeaveExpirationPreview({
    employees: [emp],
    policies: [pol],
    balances: [bal2025],
    expirationRuns: [],
    previousLeaveYear: '2025',
  });
  assert.equal(preview.length, 1);
  assert.equal(preview[0].daysToExpire, 4);
  assert.equal(preview[0].newLeaveYear, '2026');
  assert.equal(preview[0].newOpeningBalance, 0);
  assert.equal(preview[0].alreadyExpired, false);

  const deps: LeaveEngineDeps = {
    getEmployees: async () => [emp],
    getPolicies: async () => [pol],
    getBalances: async () => Array.from(balStore.values()),
    saveBalance: async (b) => {
      balStore.set(b.balanceId, b);
      return true;
    },
    saveTransaction: async (t) => {
      txStore.push(t);
      return true;
    },
    getExpirationRuns: async () => runStore,
    saveExpirationRun: async (r) => {
      runStore.push(r);
      return true;
    },
    saveAuditLog: async () => true,
    withLock: async (_k, fn) => fn(),
  };

  const firstRun = await processConfirmYearEndExpiration(
    {
      adminEmail: 'xiao89031@gmail.com',
      role: 'superadmin',
      permissions: ['leave_expire'],
      body: { previousLeaveYear: '2025' },
    },
    deps
  );
  assert.equal(firstRun.ok, true);
  assert.equal(firstRun.expiredCount, 1);
  assert.equal(firstRun.totalExpiredDays, 4);

  const closed2025 = balStore.get('E001_2025')!;
  const opened2026 = balStore.get('E001_2026')!;
  assert.equal(closed2025.isExpiredClosed, true);
  assert.equal(closed2025.expiredLeave, 4);
  assert.equal(closed2025.remainingBalance, 0);
  assert.equal(opened2026.openingBalance, 0);
  assert.equal(txStore[0].transactionType, 'leave_expiration');
  assert.equal(txStore[0].daysDelta, -4);

  // Duplicate expiration must be blocked with 409
  const duplicateRun = await processConfirmYearEndExpiration(
    {
      adminEmail: 'xiao89031@gmail.com',
      role: 'superadmin',
      permissions: ['leave_expire'],
      body: { previousLeaveYear: '2025' },
    },
    deps
  );
  assert.equal(duplicateRun.ok, false);
  assert.equal(duplicateRun.status, 409);
  assert.match(duplicateRun.error || '', /Duplicate Expiration Blocked/i);
});

// Scenarios 11, 12, 13, 15, 17: Approved Annual Leave, Pending/Rejected/Cancelled non-deduction & reversal, Duplicate approval blocking, Paid Days & Earned Basic Salary exact math, Locked Payroll preservation
test('11-13, 15, 17. Annual leave approval deducts balance & preserves salary; cancel reverses; duplicate approve blocked; locked payroll untouched', async () => {
  const emp = makeEmployee({ employeeId: 'E001', employeeName: 'LY Mi' });
  const pol = makePolicy();
  const bal: EmployeeLeaveBalance = {
    id: 'E001_2026',
    balanceId: 'E001_2026',
    employeeId: 'E001',
    employeeName: 'LY Mi',
    policyId: pol.policyId,
    policyName: pol.policyName,
    leaveYear: '2026',
    leaveYearStart: '2026-01-01',
    leaveYearEnd: '2026-12-31',
    openingBalance: 0,
    earnedLeave: 10,
    usedLeave: 0,
    approvedAdjustments: 0,
    expiredLeave: 0,
    remainingBalance: 10,
    isExpiredClosed: false,
    lastCalculatedAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };

  const pendingAnnual: LeaveRequest = {
    id: 'req_1',
    requestId: 'req_1',
    employeeId: 'E001',
    employeeName: 'LY Mi',
    leaveType: 'annual',
    startDate: '2026-11-05',
    endDate: '2026-11-06',
    totalDays: 2,
    isPaidLeave: true,
    leaveYear: '2026',
    affectedPayrollMonths: ['2026-11', '2026-10'],
    status: 'pending',
    createdBy: 'admin@test.com',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
  };

  const unlockedNovPayroll: PayrollRecord = {
    id: '2026-11_E001',
    payrollRecordId: '2026-11_E001',
    employeeId: 'E001',
    payrollMonth: '2026-11',
    employeeName: 'LY Mi',
    position: 'Operations',
    department: 'Operations',
    telegramChatId: '542109876',
    netSalary: 700,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 23,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 23,
      [PAYROLL_KEYS.DAILY_WAGE]: 30.43,
    },
    confirmationStatus: 'pending',
    messageStatus: 'not_sent',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  };

  const confirmedOctPayroll: PayrollRecord = {
    ...unlockedNovPayroll,
    id: '2026-10_E001',
    payrollRecordId: '2026-10_E001',
    payrollMonth: '2026-10',
    confirmationStatus: 'confirmed',
  };

  const reqStore = new Map<string, LeaveRequest>([[pendingAnnual.requestId, pendingAnnual]]);
  const balStore = new Map<string, EmployeeLeaveBalance>([[bal.balanceId, bal]]);
  const txStore: LeaveBalanceTransaction[] = [];
  const payrollStore = new Map<string, PayrollRecord>([
    ['2026-11_E001', unlockedNovPayroll],
    ['2026-10_E001', confirmedOctPayroll],
  ]);

  // Pending request does NOT appear in approved month leave aggregation
  const aggBefore = aggregateEmployeeLeaveDaysForMonth(Array.from(reqStore.values()), 'E001', '2026-11');
  assert.equal(aggBefore.approvedPaidAnnualDays, 0);

  const deps: LeaveEngineDeps = {
    getEmployees: async () => [emp],
    getPolicies: async () => [pol],
    getBalances: async () => Array.from(balStore.values()),
    saveBalance: async (b) => {
      balStore.set(b.balanceId, b);
      return true;
    },
    getRequests: async () => Array.from(reqStore.values()),
    saveRequest: async (r) => {
      reqStore.set(r.requestId, r);
      return true;
    },
    getTransactions: async () => txStore,
    saveTransaction: async (t) => {
      txStore.push(t);
      return true;
    },
    getMonthPayrollRecords: async (mId) =>
      Array.from(payrollStore.values()).filter((p) => p.payrollMonth === mId),
    savePayrollRecord: async (rec) => {
      payrollStore.set(rec.payrollRecordId, rec);
      return true;
    },
    saveAuditLog: async () => true,
    withLock: async (_k, fn) => fn(),
  };

  const appRes = await processReviewLeaveRequest(
    {
      adminEmail: 'hr@test.com',
      role: 'hr_manager',
      permissions: ['leave_approve'],
      body: { requestId: 'req_1', action: 'approve' },
    },
    deps
  );

  assert.equal(appRes.ok, true);
  assert.equal(balStore.get('E001_2026')!.remainingBalance, 8);
  assert.deepEqual(appRes.skippedLockedMonths, ['2026-10']);

  // With leave integration temporarily disabled, Nov Payroll stays untouched (Actual Attendance remains 23, netSalary remains 700, no leaveSummary)
  const updatedNov = payrollStore.get('2026-11_E001')!;
  assert.equal(updatedNov.salaryFields[PAYROLL_KEYS.ACTUAL_ATTENDANCE], 23);
  assert.equal(updatedNov.leaveSummary, undefined);
  assert.equal(updatedNov.netSalary, 700);
  // Confirmed Oct Payroll must stay untouched
  assert.equal(payrollStore.get('2026-10_E001')!.leaveSummary, undefined);

  // Duplicate approval blocked atomically
  const dupApprove = await processReviewLeaveRequest(
    {
      adminEmail: 'hr@test.com',
      role: 'hr_manager',
      permissions: ['leave_approve'],
      body: { requestId: 'req_1', action: 'approve' },
    },
    deps
  );
  assert.equal(dupApprove.ok, false);
  assert.equal(dupApprove.status, 409);

  // Cancelling approved request reverses 2 days back to 10 and restores Actual Attendance = 23
  const cancelRes = await processReviewLeaveRequest(
    {
      adminEmail: 'hr@test.com',
      role: 'hr_manager',
      permissions: ['leave_approve'],
      body: { requestId: 'req_1', action: 'cancel', reviewNotes: 'Employee rescheduled' },
    },
    deps
  );
  assert.equal(cancelRes.ok, true);
  assert.equal(balStore.get('E001_2026')!.remainingBalance, 10);
  assert.equal(txStore[txStore.length - 1].transactionType, 'reversal');
  assert.equal(payrollStore.get('2026-11_E001')!.salaryFields[PAYROLL_KEYS.ACTUAL_ATTENDANCE], 23);
});

// Scenario 14: Insufficient annual leave balance blocking & Paid + Unpaid split handling
test('14. Insufficient annual leave balance warns shortage and enforces explicit Paid + Unpaid split', () => {
  const blocked = evaluateLeaveRequestBalance({
    leaveType: 'annual',
    totalDays: 5,
    availableBalance: 2,
    isConfiguredPolicy: true,
  });
  assert.equal(blocked.canApprove, false);
  assert.equal(blocked.shortageDays, 3);
  assert.equal(blocked.requiresSplitDecision, true);
  assert.equal(blocked.suggestedPaidAnnualDays, 2);
  assert.equal(blocked.suggestedUnpaidDays, 3);

  // Attempting to grant excess paid annual leave (> available) must fail
  const invalidSplit = evaluateLeaveRequestBalance({
    leaveType: 'annual',
    totalDays: 5,
    availableBalance: 2,
    splitPaidAnnualDays: 4,
    splitUnpaidDays: 1,
    isConfiguredPolicy: true,
  });
  assert.equal(invalidSplit.canApprove, false);
  assert.match(invalidSplit.error || '', /exceeds Available Balance/i);

  // Valid explicit Paid (2) + Unpaid (3) split succeeds
  const validSplit = evaluateLeaveRequestBalance({
    leaveType: 'annual',
    totalDays: 5,
    availableBalance: 2,
    splitPaidAnnualDays: 2,
    splitUnpaidDays: 3,
    isConfiguredPolicy: true,
  });
  assert.equal(validSplit.canApprove, true);
  assert.equal(validSplit.suggestedPaidAnnualDays, 2);
  assert.equal(validSplit.suggestedUnpaidDays, 3);
});

// Scenario 16: With annual leave integration disabled, payroll computes purely from Actual Attendance
test('16. Attendance-based payroll ignores leaveIntegration and omits leave columns from Telegram & CSV', () => {
  const calc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 1000,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 25,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 20,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 100,
    },
    {
      leaveIntegration: {
        enabled: true,
        approvedPaidAnnualDays: 2,
        approvedOtherPaidDays: 0,
        approvedUnpaidDays: 3,
      },
      forceCalculateTotals: true,
    }
  );

  // Daily wage = 1000 / 25 = 40
  // Earned Basic = 40 * 20 = 800 (pure Actual Attendance, leaveIntegration disabled)
  assert.equal(calc.dailyWage, 40);
  assert.equal(calc.paidDays, 20);
  assert.equal(calc.unpaidDays, 5);
  assert.equal(calc.leaveSummary, undefined);
  assert.equal(calc.earnedBasicSalary, 800);
  assert.equal(calc.totalAllowances, 100);
  assert.equal(calc.totalDeductions, 0);
  assert.equal(calc.grossSalary, 900);
  assert.equal(calc.netSalary, 900);

  // Also verify Telegram & CSV output render Earned Basic Salary cleanly without annual leave fields
  const sampleRecord: PayrollRecord = {
    id: '2026-11_E001',
    payrollRecordId: '2026-11_E001',
    employeeId: 'E001',
    payrollMonth: '2026-11',
    employeeName: 'Sokha Meng',
    position: 'Operations',
    department: 'Operations',
    telegramChatId: '542109876',
    netSalary: calc.netSalary,
    salaryFields: calc.salaryFields,
    confirmationStatus: 'pending',
    messageStatus: 'not_sent',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };
  const tgMsg = formatTelegramSalaryDetails(sampleRecord);
  assert.match(tgMsg, /Earned Basic Salary: \$800\.00/);
  assert.equal(/[\u1780-\u17FF]/.test(tgMsg), false);
  assert.equal(tgMsg.includes('Approved Paid Annual Leave'), false);
  assert.equal(tgMsg.includes('Paid Days:'), false);
  const csvStr = generatePayrollCSVString([sampleRecord]);
  assert.equal(csvStr.includes('Approved Paid Annual Leave (Days)'), false);
  assert.equal(csvStr.includes('Paid Days'), false);
});

// Scenario 18: RBAC role & permission checks including Viewer read-only enforcement
test('18. RBAC role & permission checks enforce Super Admin, scoped HR Manager, and strictly read-only Viewer', async () => {
  assert.equal(hasLeavePermission('superadmin', [], 'leave_policies'), true);
  assert.equal(hasLeavePermission('superadmin', [], 'leave_expire'), true);
  assert.equal(hasLeavePermission('hr_manager', ['leave_view', 'leave_approve'], 'leave_approve'), true);
  assert.equal(hasLeavePermission('hr_manager', ['leave_view', 'leave_approve'], 'leave_expire'), false);
  assert.equal(hasLeavePermission('viewer', ['leave_view', 'payroll', 'employees'], 'leave_view'), true);
  assert.equal(hasLeavePermission('viewer', ['leave_view', 'leave_policies', 'leave_approve'], 'leave_policies'), false);
  assert.equal(hasLeavePermission('viewer', ['leave_view', 'leave_approve'], 'leave_approve'), false);

  // Server write endpoint handler strictly returns 403 for Viewer even if permissions array is spoofed
  const viewerPolicyAttempt = await processSaveLeavePolicy(
    {
      adminEmail: 'auditor@test.com',
      role: 'viewer',
      permissions: ['leave_policies'],
      body: { policyName: 'Bypass Policy', annualEntitlementDays: 20 },
    },
    {}
  );
  assert.equal(viewerPolicyAttempt.ok, false);
  assert.equal(viewerPolicyAttempt.status, 403);
});

// Scenario 19: leavePolicyEffectiveDate distinct from employmentStartDate blocks accrual before effective date
test('19. leavePolicyEffectiveDate blocks accrual before policy effective date (e.g. hired 2026-03-01, effective 2026-04-01)', () => {
  const emp = makeEmployee({
    employmentStartDate: '2026-03-01',
    leavePolicyEffectiveDate: '2026-04-01',
  });
  const monthlyPol = makePolicy({
    annualEntitlementDays: 12,
    accrualMethod: 'monthly_accrual',
    accrualFrequency: 'monthly',
    prorationRule: 'monthly_prorate',
    roundingRule: 'none',
  });

  // Before policy effective date (March 15 & March 31): must earn 0
  const marchMid = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: monthlyPol,
    asOfDate: '2026-03-15',
  });
  const marchEnd = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: monthlyPol,
    asOfDate: '2026-03-31',
  });
  assert.equal(marchMid.earnedLeave, 0);
  assert.equal(marchEnd.earnedLeave, 0);
  assert.match(marchMid.warning || '', /takes effect on 2026-04-01/i);

  // After April completes: April earns 1 day, NOT 2 days (March excluded)
  const aprilEnd = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: monthlyPol,
    asOfDate: '2026-04-30',
  });
  assert.equal(aprilEnd.earnedLeave, 1);

  // Annual allocation with monthly_prorate also starts counting from 2026-04-01 (9 months = 9d)
  const annualPol = makePolicy({
    annualEntitlementDays: 12,
    accrualMethod: 'annual_allocation',
    prorationRule: 'monthly_prorate',
    roundingRule: 'none',
  });
  const annualBefore = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: annualPol,
    asOfDate: '2026-03-20',
  });
  const annualAfter = calculateAnnualLeaveEntitlement({
    employee: emp,
    policy: annualPol,
    asOfDate: '2026-12-31',
  });
  assert.equal(annualBefore.earnedLeave, 0);
  assert.equal(annualAfter.earnedLeave, 9);
});

// Scenario 20: processAssignEmployeePolicy sanitizes employee payload and preserves expired closed balances
test('20. processAssignEmployeePolicy writes clean employee fields and preserves closed historical balances', async () => {
  const emp = makeEmployee({
    employeeId: 'E200',
    employmentStartDate: '2025-01-01',
    annualLeavePolicyId: 'pol_old',
    annualLeavePolicyName: 'Old Policy',
    leavePolicyEffectiveDate: '2025-01-01',
  });
  const newPol = makePolicy({
    policyId: 'pol_new',
    policyName: 'New Standard Policy',
    annualEntitlementDays: 18,
  });
  const closedBal: EmployeeLeaveBalance = {
    id: 'E200_2025',
    balanceId: 'E200_2025',
    employeeId: 'E200',
    employeeName: emp.employeeName,
    leaveYear: '2025',
    leaveYearStart: '2025-01-01',
    leaveYearEnd: '2025-12-31',
    policyId: 'pol_old',
    policyName: 'Old Policy',
    openingBalance: 0,
    earnedLeave: 15,
    usedLeave: 10,
    approvedAdjustments: 0,
    expiredLeave: 5,
    remainingBalance: 0,
    isExpiredClosed: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  let savedEmp: Employee | null = null;
  let savedBalCount = 0;
  const savedLogs: LeavePolicyChangeLog[] = [];
  const deps: LeaveEngineDeps = {
    getEmployees: async () => [emp],
    saveEmployee: async (e) => {
      savedEmp = e;
      return true;
    },
    getPolicies: async () => [newPol],
    getBalances: async () => [closedBal],
    saveBalance: async () => {
      savedBalCount++;
      return true;
    },
    getPolicyChangeLogs: async () => [],
    savePolicyChangeLog: async (l) => {
      savedLogs.push(l);
      return true;
    },
    saveAuditLog: async () => true,
  };

  const res = await processAssignEmployeePolicy(
    {
      adminEmail: 'superadmin@primeway.com',
      role: 'superadmin',
      permissions: ['leave_policies'],
      body: {
        employeeId: 'E200',
        policyId: 'pol_new',
        effectiveDate: '2025-06-01',
        asOfDate: '2025-12-31',
        reason: 'Policy tier upgrade',
      },
    },
    deps
  );

  assert.equal(res.ok, true);
  assert.ok(savedEmp);
  assert.equal((savedEmp as Employee).annualLeavePolicyId, 'pol_new');
  assert.equal((savedEmp as Employee).leavePolicyEffectiveDate, '2025-06-01');
  assert.equal((savedEmp as Employee).updatedBy, 'superadmin@primeway.com');
  assert.equal(savedLogs.length, 1);
  assert.equal(savedLogs[0].previousPolicyId, 'pol_old');
  assert.equal(savedLogs[0].newPolicyId, 'pol_new');
  // Closed historical balance must NOT be overwritten
  assert.equal(savedBalCount, 0);
});

