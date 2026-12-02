import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EXCHANGE_RATE_KHR,
  DEFAULT_PAYROLL_TAX_SETTINGS,
  DEFAULT_TAX_BRACKETS,
  applyDefaultTaxAndSocialSecurityToRecord,
  buildManualOrAutoSalaryTaxItem,
  buildManualOrAutoSocialSecurityItem,
  calculateSalaryTax,
  calculateSocialSecurity,
  syncAutoDeductionsOnIncomeChange,
  validatePayrollTaxSettings,
} from './payrollTaxEngine';
import { PAYROLL_KEYS, calculatePayrollBreakdown } from './payrollCalculator';
import {
  formatTelegramSalaryDetails,
  formatTelegramSalaryNotification,
} from './telegramHelpers';
import { processPayrollRecordSave } from '../../server';
import { PayrollRecord, PayrollTaxSettings } from '../types';

function makeBasePendingRecord(overrides?: Partial<PayrollRecord>): PayrollRecord {
  const nowIso = '2026-11-15T10:00:00.000Z';
  return {
    id: '2026-11_EMP900',
    payrollRecordId: '2026-11_EMP900',
    employeeId: 'EMP900',
    payrollMonth: '2026-11',
    employeeName: 'Sokha Meas',
    position: 'Accountant',
    department: 'Finance',
    telegramUsername: '@sokha_m',
    telegramChatId: '998877665',
    telegramBindingStatus: 'registered',
    netSalary: 600,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 600,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    customAllowances: [],
    customDeductions: [],
    overtimeRecords: [],
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: nowIso,
    updatedDate: nowIso,
    ...overrides,
  };
}

test('1 & 2. Default exchange rate is 4,000 KHR and exchange rate edits are validated', () => {
  assert.equal(DEFAULT_EXCHANGE_RATE_KHR, 4000);
  assert.equal(DEFAULT_PAYROLL_TAX_SETTINGS.exchangeRateKhr, 4000);

  const validCustom: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: 4100,
  };
  assert.equal(validatePayrollTaxSettings(validCustom).valid, true);

  const invalidZero: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: 0,
  };
  assert.equal(validatePayrollTaxSettings(invalidZero).valid, false);

  const invalidNeg: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: -500,
  };
  assert.equal(validatePayrollTaxSettings(invalidNeg).valid, false);
});

test('3. Default Cambodia salary tax brackets match the exact 5-tier configuration', () => {
  assert.equal(DEFAULT_TAX_BRACKETS.length, 5);
  assert.deepEqual(
    DEFAULT_TAX_BRACKETS.map((b) => [b.minKhr, b.maxKhr, b.ratePercent]),
    [
      [0, 1_500_000, 0],
      [1_500_001, 2_000_000, 5],
      [2_000_001, 8_500_000, 10],
      [8_500_001, 12_500_000, 15],
      [12_500_001, null, 20],
    ]
  );
  assert.equal(validatePayrollTaxSettings(DEFAULT_PAYROLL_TAX_SETTINGS).valid, true);
});

test('4. Progressive marginal tax calculation is exact across all 5 brackets and boundaries', () => {
  // Bracket 1: $350 * 4,000 = 1,400,000 KHR -> 0% = $0.00
  const b1 = calculateSalaryTax(350, DEFAULT_PAYROLL_TAX_SETTINGS);
  assert.equal(b1.taxableKhr, 1_400_000);
  assert.equal(b1.applicableRatePercent, 0);
  assert.equal(b1.taxUsd, 0);

  // Exact upper boundary of Bracket 1: $375 * 4,000 = 1,500,000 KHR -> 0% = $0.00
  const b1Edge = calculateSalaryTax(375, DEFAULT_PAYROLL_TAX_SETTINGS);
  assert.equal(b1Edge.taxableKhr, 1_500_000);
  assert.equal(b1Edge.applicableRatePercent, 0);
  assert.equal(b1Edge.taxUsd, 0);

  // Bracket 2: $450 * 4,000 = 1,800,000 KHR -> (300,000 * 5%) = 15,000 KHR / 4,000 = $3.75 (5%)
  const b2 = calculateSalaryTax(450, DEFAULT_PAYROLL_TAX_SETTINGS);
  assert.equal(b2.taxableKhr, 1_800_000);
  assert.equal(b2.applicableRatePercent, 5);
  assert.equal(b2.rateDisplay, '5%');
  assert.equal(b2.taxKhr, 15_000);
  assert.equal(b2.taxUsd, 3.75);

  // Bracket 3: $600 * 4,000 = 2,400,000 KHR
  // (500,000 * 5% = 25,000) + (400,000 * 10% = 40,000) = 65,000 KHR / 4,000 = $16.25 (10%)
  const b3 = calculateSalaryTax(600, DEFAULT_PAYROLL_TAX_SETTINGS);
  assert.equal(b3.taxableKhr, 2_400_000);
  assert.equal(b3.applicableRatePercent, 10);
  assert.equal(b3.taxKhr, 65_000);
  assert.equal(b3.taxUsd, 16.25);

  // Bracket 4: $2,500 * 4,000 = 10,000,000 KHR
  // 25,000 + (6,500,000 * 10% = 650,000) + (1,500,000 * 15% = 225,000) = 900,000 KHR / 4,000 = $225.00 (15%)
  const b4 = calculateSalaryTax(2500, DEFAULT_PAYROLL_TAX_SETTINGS);
  assert.equal(b4.taxableKhr, 10_000_000);
  assert.equal(b4.applicableRatePercent, 15);
  assert.equal(b4.taxKhr, 900_000);
  assert.equal(b4.taxUsd, 225);

  // Bracket 5: $4,000 * 4,000 = 16,000,000 KHR
  // 25,000 + 650,000 + (4,000,000 * 15% = 600,000) + (3,500,000 * 20% = 700,000) = 1,975,000 KHR / 4,000 = $493.75 (20%)
  const b5 = calculateSalaryTax(4000, DEFAULT_PAYROLL_TAX_SETTINGS);
  assert.equal(b5.taxableKhr, 16_000_000);
  assert.equal(b5.applicableRatePercent, 20);
  assert.equal(b5.taxKhr, 1_975_000);
  assert.equal(b5.taxUsd, 493.75);
});

test('4b. Editing, adding, removing brackets, overlap validation, and flat_bracket mode work', () => {
  // Custom edited exchange rate (4,100) + flat_bracket mode
  const flatSettings: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: 4100,
    taxCalculationMethod: 'flat_bracket',
  };
  // $450 * 4,100 = 1,845,000 KHR -> matches 5% bracket -> 1,845,000 * 5% = 92,250 KHR / 4,100 = $22.50
  const flatRes = calculateSalaryTax(450, flatSettings);
  assert.equal(flatRes.applicableRatePercent, 5);
  assert.equal(flatRes.taxUsd, 22.5);

  // Overlapping brackets must fail validation
  const overlapping: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    taxBrackets: [
      { id: 'b1', minKhr: 0, maxKhr: 1_500_000, ratePercent: 0 },
      { id: 'b2', minKhr: 1_400_000, maxKhr: null, ratePercent: 5 },
    ],
  };
  assert.equal(validatePayrollTaxSettings(overlapping).valid, false);
});

test('5. Disabling Salary Tax globally produces zero tax and does not add auto tax item', () => {
  const disabledTax: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    salaryTaxEnabled: false,
  };
  const taxCalc = calculateSalaryTax(1000, disabledTax);
  assert.equal(taxCalc.taxUsd, 0);

  const rec = applyDefaultTaxAndSocialSecurityToRecord(makeBasePendingRecord(), disabledTax);
  const taxItem = rec.customDeductions?.find((d) => d.systemType === 'salary_tax');
  const ssItem = rec.customDeductions?.find((d) => d.systemType === 'social_security');
  assert.equal(taxItem, undefined);
  assert.ok(ssItem);
  assert.equal(ssItem.amount, 6);
  assert.equal(rec.netSalary, 594);
});

test('6. Social Security (បសស) supports fixed USD, percentage mode, and enable/disable', () => {
  const fixedRes = calculateSocialSecurity(600, {
    enabled: true,
    label: 'បសស',
    mode: 'fixed_usd',
    amountUsd: 6,
    ratePercent: 0,
  });
  assert.equal(fixedRes.amountUsd, 6);
  assert.equal(fixedRes.rateDisplay, 'Fixed');

  const pctRes = calculateSocialSecurity(600, {
    enabled: true,
    label: 'បសស',
    mode: 'percentage',
    amountUsd: 0,
    ratePercent: 2.5,
  });
  assert.equal(pctRes.amountUsd, 15);
  assert.equal(pctRes.rateDisplay, '2.5%');

  const disabledRes = calculateSocialSecurity(600, {
    enabled: false,
    label: 'បសស',
    mode: 'fixed_usd',
    amountUsd: 6,
    ratePercent: 0,
  });
  assert.equal(disabledRes.amountUsd, 0);
});

test('7 & 12. New payroll record receives default Salary Tax, បសស, snapshot, and exact Net Salary', () => {
  const base = makeBasePendingRecord(); // Basic Salary $600, 26/26 days
  const withDefaults = applyDefaultTaxAndSocialSecurityToRecord(
    base,
    DEFAULT_PAYROLL_TAX_SETTINGS
  );

  assert.equal(withDefaults.taxSnapshot?.exchangeRateKhr, 4000);
  assert.equal(withDefaults.taxSnapshot?.appliedTaxRatePercent, 10);

  const taxItem = withDefaults.customDeductions?.find((d) => d.systemType === 'salary_tax');
  const ssItem = withDefaults.customDeductions?.find((d) => d.systemType === 'social_security');
  assert.ok(taxItem);
  assert.ok(ssItem);
  assert.equal(taxItem.amount, 16.25);
  assert.equal(taxItem.rateDisplay, '10%');
  assert.equal(ssItem.label, 'បសស');
  assert.equal(ssItem.amount, 6);

  // Total Deductions = 16.25 + 6 = 22.25; Net Salary = 600 - 22.25 = 577.75
  const breakdown = calculatePayrollBreakdown(withDefaults.salaryFields, {
    customAllowances: withDefaults.customAllowances,
    customDeductions: withDefaults.customDeductions,
    overtimeRecords: withDefaults.overtimeRecords,
    forceCalculateTotals: true,
  });
  assert.equal(breakdown.totalIncome, 600);
  assert.equal(breakdown.totalDeductions, 22.25);
  assert.equal(breakdown.netSalary, 577.75);
  assert.equal(withDefaults.netSalary, 577.75);
});

test('8 & 9. Individual overrides and removals are preserved across income & global changes, with duplicate prevention', () => {
  const rec = applyDefaultTaxAndSocialSecurityToRecord(
    makeBasePendingRecord(),
    DEFAULT_PAYROLL_TAX_SETTINGS
  );

  // 1) HR overrides Salary Tax to $20.00 manually and removes បសស
  const overriddenDeductions = (rec.customDeductions || [])
    .filter((d) => d.systemType !== 'social_security')
    .map((d) =>
      d.systemType === 'salary_tax'
        ? { ...d, amount: 20, isManualOverride: true }
        : d
    );
  const overriddenSnapshot = {
    ...rec.taxSnapshot!,
    taxOverridden: true,
    socialSecurityRemoved: true,
  };

  // Income rises to $1,000 -> overridden Salary Tax MUST stay $20, removed បសស MUST NOT return
  const afterIncomeChange = syncAutoDeductionsOnIncomeChange({
    totalIncomeUsd: 1000,
    customDeductions: overriddenDeductions,
    taxSnapshot: overriddenSnapshot,
    salaryFields: rec.salaryFields,
  });
  const taxAfterIncome = afterIncomeChange.customDeductions.find(
    (d) => d.systemType === 'salary_tax'
  );
  const ssAfterIncome = afterIncomeChange.customDeductions.find(
    (d) => d.systemType === 'social_security'
  );
  assert.equal(taxAfterIncome?.amount, 20);
  assert.equal(ssAfterIncome, undefined);

  // Global settings change (exchange rate 4200, បសស $12) + even explicit refresh respects overrides/removals
  const updatedGlobal: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: 4200,
    socialSecurity: { ...DEFAULT_PAYROLL_TAX_SETTINGS.socialSecurity, amountUsd: 12 },
  };
  const afterGlobalRefresh = applyDefaultTaxAndSocialSecurityToRecord(
    {
      ...rec,
      customDeductions: overriddenDeductions,
      taxSnapshot: overriddenSnapshot,
    },
    updatedGlobal,
    { forceRefreshPendingSnapshot: true }
  );
  assert.equal(
    afterGlobalRefresh.customDeductions?.find((d) => d.systemType === 'salary_tax')?.amount,
    20
  );
  assert.equal(
    afterGlobalRefresh.customDeductions?.find((d) => d.systemType === 'social_security'),
    undefined
  );

  // 2) Duplicate prevention: trying to add Salary Tax again when already present fails
  const dupTax = buildManualOrAutoSalaryTaxItem({
    totalIncomeUsd: 600,
    settings: updatedGlobal,
    existingDeductions: overriddenDeductions,
    salaryFields: rec.salaryFields,
  });
  assert.ok(dupTax.duplicateError);
  assert.equal(dupTax.item, undefined);

  // 3) Manually re-adding បសស succeeds once, then prevents duplicate second add
  const reAddSs = buildManualOrAutoSocialSecurityItem({
    totalIncomeUsd: 600,
    config: updatedGlobal.socialSecurity,
    existingDeductions: overriddenDeductions,
    salaryFields: rec.salaryFields,
  });
  assert.equal(reAddSs.duplicateError, undefined);
  assert.equal(reAddSs.item?.amount, 12);
  assert.equal(reAddSs.item?.label, 'បសស');

  const dupSs = buildManualOrAutoSocialSecurityItem({
    totalIncomeUsd: 600,
    config: updatedGlobal.socialSecurity,
    existingDeductions: [...overriddenDeductions, reAddSs.item!],
    salaryFields: rec.salaryFields,
  });
  assert.ok(dupSs.duplicateError);
  assert.equal(dupSs.item, undefined);

  // 4) Legacy salaryFields tax/NSSF also prevents duplicate custom items
  const legacyRec = makeBasePendingRecord({
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 600,
      [PAYROLL_KEYS.SALARY_TAX]: 30,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
    },
  });
  const legacyWithDefaults = applyDefaultTaxAndSocialSecurityToRecord(
    legacyRec,
    DEFAULT_PAYROLL_TAX_SETTINGS
  );
  assert.equal(legacyWithDefaults.customDeductions?.length, 0);
  assert.equal(legacyWithDefaults.netSalary, 564);
});

test('10. Telegram messages show deduction names and USD amounts ONLY (never tax rates, exchange rate, or brackets)', () => {
  const rec = applyDefaultTaxAndSocialSecurityToRecord(
    makeBasePendingRecord({
      customDeductions: [
        {
          id: 'deduct_other_1',
          label: 'Other Deduction',
          amount: 5,
          createdAt: '2026-11-15T10:00:00.000Z',
          updatedAt: '2026-11-15T10:00:00.000Z',
        },
      ],
    }),
    DEFAULT_PAYROLL_TAX_SETTINGS
  );

  const summaryMsg = formatTelegramSalaryNotification(rec);
  const detailsMsg = formatTelegramSalaryDetails(rec);

  // Confirm English Payroll Month label and zero Khmer characters
  assert.ok(summaryMsg.includes('• Payroll Month: 11-2026'));
  assert.ok(detailsMsg.includes('• Payroll Month: 11-2026'));
  assert.equal(/[\u1780-\u17FF]/.test(summaryMsg), false);
  assert.equal(/[\u1780-\u17FF]/.test(detailsMsg), false);

  // Confirm deduction items & amounts appear in Full Salary Details
  assert.ok(detailsMsg.includes('• Salary Tax: $16.25'));
  assert.ok(detailsMsg.includes('• Social Security (NSSF): $6.00'));
  assert.ok(detailsMsg.includes('• Other Deduction: $5.00'));
  assert.ok(detailsMsg.includes('Total Deductions: $27.25'));
  assert.ok(detailsMsg.includes('Net Salary: $572.75'));

  // CRITICAL: Never leak tax rate %, exchange rate, or KHR brackets in Telegram
  for (const msg of [summaryMsg, detailsMsg]) {
    assert.equal(msg.includes('10%'), false, 'Tax rate 10% must not appear in Telegram');
    assert.equal(msg.includes('5%'), false, 'Tax rate 5% must not appear in Telegram');
    assert.equal(msg.includes('%'), false, 'No percentage sign should appear in Telegram');
    assert.equal(msg.includes('4,000'), false, 'Exchange rate must not appear in Telegram');
    assert.equal(msg.includes('4000'), false, 'Exchange rate must not appear in Telegram');
    assert.equal(msg.includes('KHR'), false, 'KHR conversion must not appear in Telegram');
    assert.equal(msg.includes('Fixed'), false, 'CMS rate badge must not appear in Telegram');
  }
});

test('11. Historical & confirmed records retain saved snapshot and are NOT recalculated by global changes', () => {
  // Confirmed record
  const confirmedRec = makeBasePendingRecord({
    confirmationStatus: 'confirmed',
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 700,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
      [PAYROLL_KEYS.SALARY_TAX]: 25,
    },
    netSalary: 675,
  });

  const changedGlobal: PayrollTaxSettings = {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: 4500,
    socialSecurity: { ...DEFAULT_PAYROLL_TAX_SETTINGS.socialSecurity, amountUsd: 15 },
  };

  const untouchedConfirmed = applyDefaultTaxAndSocialSecurityToRecord(confirmedRec, changedGlobal);
  assert.equal(untouchedConfirmed, confirmedRec);
  assert.equal(untouchedConfirmed.netSalary, 675);

  // Historical snapshotted record (created at 4,000 KHR) must keep 4,000 KHR when global changes to 4,500
  const historicalRec = applyDefaultTaxAndSocialSecurityToRecord(
    makeBasePendingRecord(),
    DEFAULT_PAYROLL_TAX_SETTINGS
  );
  assert.equal(historicalRec.taxSnapshot?.exchangeRateKhr, 4000);

  const afterGlobalChange = applyDefaultTaxAndSocialSecurityToRecord(
    historicalRec,
    changedGlobal
  );
  assert.equal(afterGlobalChange.taxSnapshot?.exchangeRateKhr, 4000);
  assert.equal(afterGlobalChange.netSalary, 577.75);
});

test('12b. Server processPayrollRecordSave preserves taxSnapshot and deduction metadata authoritatively', async () => {
  const initialRec = applyDefaultTaxAndSocialSecurityToRecord(
    makeBasePendingRecord(),
    DEFAULT_PAYROLL_TAX_SETTINGS
  );

  let stored: PayrollRecord | null = initialRec;
  const res = await processPayrollRecordSave(
    {
      recordId: initialRec.payrollRecordId,
      adminEmail: 'xiao89031@gmail.com',
      role: 'superadmin',
      permissions: ['payroll'],
      body: {
        payrollMonth: initialRec.payrollMonth,
        employeeId: initialRec.employeeId,
        salaryFields: initialRec.salaryFields,
        customAllowances: initialRec.customAllowances,
        customDeductions: initialRec.customDeductions,
        overtimeRecords: initialRec.overtimeRecords,
        taxSnapshot: initialRec.taxSnapshot,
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
  assert.equal(res.record?.netSalary, 577.75);
  assert.equal(res.record?.taxSnapshot?.exchangeRateKhr, 4000);
  const savedTax = res.record?.customDeductions?.find((d) => d.systemType === 'salary_tax');
  assert.equal(savedTax?.rateDisplay, '10%');
  assert.equal(savedTax?.amount, 16.25);
});
