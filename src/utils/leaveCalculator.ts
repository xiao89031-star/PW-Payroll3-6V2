import {
  AnnualLeavePolicy,
  Employee,
  EmployeeLeaveBalance,
  LeaveCustomScheduleMilestone,
  LeaveExpirationPreviewItem,
  LeaveExpirationRun,
  LeaveMigrationPreviewItem,
  LeavePolicyChangeLog,
  LeaveRequest,
  LeaveRoundingRule,
  LeaveType,
} from '../types';

export interface LeaveYearPeriod {
  leaveYear: string;
  leaveYearStart: string; // YYYY-MM-DD
  leaveYearEnd: string; // YYYY-MM-DD
  startYear: number;
}

export function roundToTwoDecimals(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function roundLeaveDays(value: number, rule: LeaveRoundingRule = 'none'): number {
  if (!Number.isFinite(value)) return 0;
  const safe = Math.round((value + Number.EPSILON) * 1000000) / 1000000;
  switch (rule) {
    case 'nearest_half':
      return Math.round(safe * 2) / 2;
    case 'floor_half':
      return Math.floor(safe * 2 + 1e-9) / 2;
    case 'ceil_half':
      return Math.ceil(safe * 2 - 1e-9) / 2;
    case 'nearest_whole':
      return Math.round(safe);
    case 'floor_whole':
      return Math.floor(safe + 1e-9);
    case 'none':
    default:
      return roundToTwoDecimals(safe);
  }
}

export function parseIsoDateParts(dateStr: string): { year: number; month: number; day: number } | null {
  const clean = String(dateStr || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() + 1 !== month ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function formatUtcDate(utcMs: number): string {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toUtcMs(dateStr: string): number {
  const parts = parseIsoDateParts(dateStr);
  if (!parts) {
    throw new Error(`Invalid ISO date string: "${dateStr}". Expected YYYY-MM-DD.`);
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

export function clampDayInMonth(year: number, month: number, day: number): number {
  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Math.max(1, Math.min(day, lastDayOfMonth));
}

export function makeIsoDate(year: number, month: number, day: number): string {
  const safeDay = clampDayInMonth(year, month, day);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

export function addDaysIso(dateStr: string, days: number): string {
  const ms = toUtcMs(dateStr);
  return formatUtcDate(ms + days * 86400000);
}

export function addMonthsIso(dateStr: string, months: number): string {
  const parts = parseIsoDateParts(dateStr);
  if (!parts) throw new Error(`Invalid ISO date string: "${dateStr}"`);
  const totalMonths = (parts.year * 12) + (parts.month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  return makeIsoDate(targetYear, targetMonth, parts.day);
}

export function daysBetweenInclusive(startDate: string, endDate: string): number {
  const startMs = toUtcMs(startDate);
  const endMs = toUtcMs(endDate);
  if (endMs < startMs) return 0;
  return Math.floor((endMs - startMs) / 86400000) + 1;
}

export function getAffectedPayrollMonths(startDate: string, endDate: string): string[] {
  const start = parseIsoDateParts(startDate);
  const end = parseIsoDateParts(endDate);
  if (!start || !end) return [];
  if (toUtcMs(endDate) < toUtcMs(startDate)) return [];
  const months: string[] = [];
  let cursorYear = start.year;
  let cursorMonth = start.month;
  while (cursorYear < end.year || (cursorYear === end.year && cursorMonth <= end.month)) {
    months.push(`${cursorYear}-${String(cursorMonth).padStart(2, '0')}`);
    cursorMonth++;
    if (cursorMonth > 12) {
      cursorMonth = 1;
      cursorYear++;
    }
  }
  return months;
}

export function countLeaveDaysInMonth(
  startDate: string,
  endDate: string,
  totalRequestDays: number,
  targetMonthId: string
): number {
  const match = /^(\d{4})-(\d{2})$/.exec(targetMonthId);
  if (!match) return 0;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const monthStart = makeIsoDate(y, m, 1);
  const monthEnd = makeIsoDate(y, m, 31);

  const overlapStart = startDate > monthStart ? startDate : monthStart;
  const overlapEnd = endDate < monthEnd ? endDate : monthEnd;
  if (overlapEnd < overlapStart) return 0;

  const calendarDaysInRequest = daysBetweenInclusive(startDate, endDate);
  const calendarDaysInMonth = daysBetweenInclusive(overlapStart, overlapEnd);
  if (calendarDaysInRequest <= 0) return 0;
  if (startDate >= monthStart && endDate <= monthEnd) {
    return roundToTwoDecimals(totalRequestDays);
  }
  // Proportional split if leave request spans across month boundary
  return roundToTwoDecimals((totalRequestDays * calendarDaysInMonth) / calendarDaysInRequest);
}

/**
 * Resolves the leave year boundaries based on policy leaveYearStartMonth & leaveYearStartDay.
 */
export function resolveLeaveYearPeriod(
  referenceDate: string,
  leaveYearStartMonth: number = 1,
  leaveYearStartDay: number = 1
): LeaveYearPeriod {
  const parts = parseIsoDateParts(referenceDate) || { year: new Date().getUTCFullYear(), month: 1, day: 1 };
  const candidateStartThisYear = makeIsoDate(parts.year, leaveYearStartMonth, leaveYearStartDay);
  const startYear = referenceDate >= candidateStartThisYear ? parts.year : parts.year - 1;
  const leaveYearStart = makeIsoDate(startYear, leaveYearStartMonth, leaveYearStartDay);
  const nextCycleStart = makeIsoDate(startYear + 1, leaveYearStartMonth, leaveYearStartDay);
  const leaveYearEnd = addDaysIso(nextCycleStart, -1);
  const endYear = parseIsoDateParts(leaveYearEnd)?.year ?? startYear;
  const leaveYear =
    leaveYearStartMonth === 1 && leaveYearStartDay === 1
      ? String(startYear)
      : endYear !== startYear
      ? `${startYear}-${endYear}`
      : String(startYear);

  return {
    leaveYear,
    leaveYearStart,
    leaveYearEnd,
    startYear,
  };
}

export function getNextLeaveYearPeriod(
  previousLeaveYear: string,
  leaveYearStartMonth: number = 1,
  leaveYearStartDay: number = 1
): LeaveYearPeriod {
  const match = /^(\d{4})/.exec(String(previousLeaveYear || '').trim());
  const prevStartYear = match ? Number(match[1]) : new Date().getUTCFullYear();
  const nextStartDate = makeIsoDate(prevStartYear + 1, leaveYearStartMonth, leaveYearStartDay);
  return resolveLeaveYearPeriod(nextStartDate, leaveYearStartMonth, leaveYearStartDay);
}

export function calculateCompletedServiceYears(
  employmentStartDate: string,
  referenceDate: string
): number {
  const start = parseIsoDateParts(employmentStartDate);
  const ref = parseIsoDateParts(referenceDate);
  if (!start || !ref || referenceDate < employmentStartDate) return 0;
  let years = ref.year - start.year;
  if (ref.month < start.month || (ref.month === start.month && ref.day < start.day)) {
    years -= 1;
  }
  return Math.max(0, years);
}

export function resolveEffectiveEntitlementDays(
  policy: AnnualLeavePolicy,
  employmentStartDate: string,
  referenceDate: string
): number {
  if (Array.isArray(policy.tenureRules) && policy.tenureRules.length > 0) {
    const years = calculateCompletedServiceYears(employmentStartDate, referenceDate);
    const matched = policy.tenureRules.find(
      (rule) =>
        years >= (rule.minYears ?? 0) &&
        (rule.maxYears === undefined || rule.maxYears === null || years < rule.maxYears)
    );
    if (matched && Number.isFinite(matched.entitlementDays)) {
      return Math.max(0, matched.entitlementDays);
    }
  }
  return Math.max(0, Number(policy.annualEntitlementDays) || 0);
}

export function calculateEligibilityStartDate(
  employmentStartDate: string,
  policy: AnnualLeavePolicy
): string {
  let eligibleDate = employmentStartDate;
  if (policy.eligibilityStartRule === 'hire_date') {
    return employmentStartDate;
  }
  if (policy.waitingPeriodMonths && policy.waitingPeriodMonths > 0) {
    eligibleDate = addMonthsIso(eligibleDate, policy.waitingPeriodMonths);
  }
  if (policy.waitingPeriodDays && policy.waitingPeriodDays > 0) {
    eligibleDate = addDaysIso(eligibleDate, policy.waitingPeriodDays);
  }
  return eligibleDate;
}

function computeSinglePolicyAccrualForWindow(params: {
  policy: AnnualLeavePolicy;
  employmentStartDate: string;
  policyEffectiveDate?: string;
  leaveYearStart: string;
  leaveYearEnd: string;
  windowStart: string;
  windowEnd: string;
  isSplitWindow?: boolean;
}): number {
  const {
    policy,
    employmentStartDate,
    policyEffectiveDate,
    leaveYearStart,
    leaveYearEnd,
    windowStart,
    windowEnd,
  } = params;
  if (policy.status !== 'active') return 0;
  if (windowEnd < windowStart) return 0;

  const eligibilityDate = calculateEligibilityStartDate(employmentStartDate, policy);
  const accrualAnchorDate =
    policyEffectiveDate && policyEffectiveDate > employmentStartDate
      ? policyEffectiveDate
      : employmentStartDate;
  const effectiveAsOf = windowEnd > leaveYearEnd ? leaveYearEnd : windowEnd;
  if (effectiveAsOf < eligibilityDate || effectiveAsOf < employmentStartDate || effectiveAsOf < accrualAnchorDate) {
    return 0;
  }

  const baseEntitlement = resolveEffectiveEntitlementDays(policy, employmentStartDate, effectiveAsOf);
  if (baseEntitlement <= 0) return 0;

  // Determine proration factor for mid-year joiners or mid-year policy effective dates
  const totalDaysInLeaveYear = daysBetweenInclusive(leaveYearStart, leaveYearEnd);
  let annualEntitlementForEmployee = baseEntitlement;
  const joinEffectiveDate = accrualAnchorDate > leaveYearStart ? accrualAnchorDate : leaveYearStart;

  if (accrualAnchorDate > leaveYearStart && policy.prorationRule !== 'none') {
    if (policy.prorationRule === 'calendar_days') {
      const remainingDays = daysBetweenInclusive(joinEffectiveDate, leaveYearEnd);
      annualEntitlementForEmployee = (baseEntitlement * remainingDays) / Math.max(1, totalDaysInLeaveYear);
    } else if (policy.prorationRule === 'monthly_prorate') {
      let eligibleMonths = 0;
      for (let m = 0; m < 12; m++) {
        const mStart = addMonthsIso(leaveYearStart, m);
        if (mStart >= joinEffectiveDate || (parseIsoDateParts(joinEffectiveDate)?.day === 1 && mStart === joinEffectiveDate)) {
          eligibleMonths++;
        } else {
          const mEnd = addDaysIso(addMonthsIso(leaveYearStart, m + 1), -1);
          if (joinEffectiveDate <= mStart) {
            eligibleMonths++;
          } else if (joinEffectiveDate <= mEnd) {
            // Joined mid-month: count full month if day <= 15
            const joinParts = parseIsoDateParts(joinEffectiveDate);
            if (joinParts && joinParts.day <= 15) {
              eligibleMonths++;
            }
          }
        }
      }
      annualEntitlementForEmployee = (baseEntitlement * Math.min(12, eligibleMonths)) / 12;
    }
  }

  // Respect waiting period, policy effective date, and policy split window start
  const totalWindowDays = daysBetweenInclusive(windowStart, windowEnd);
  const fullPolicyWindow = windowStart <= leaveYearStart && effectiveAsOf >= leaveYearEnd;
  let effectiveAccrualStart = eligibilityDate > windowStart ? eligibilityDate : windowStart;
  if (accrualAnchorDate > effectiveAccrualStart) {
    effectiveAccrualStart = accrualAnchorDate;
  }

  if (effectiveAsOf < effectiveAccrualStart) {
    return 0;
  }

  let rawEarned = 0;
  if (policy.accrualMethod === 'annual_allocation') {
    if (params.isSplitWindow) {
      const activeWindowDays = daysBetweenInclusive(windowStart, effectiveAsOf);
      rawEarned = (baseEntitlement * activeWindowDays) / Math.max(1, totalDaysInLeaveYear);
    } else if (windowStart <= joinEffectiveDate && effectiveAsOf >= eligibilityDate) {
      rawEarned = annualEntitlementForEmployee;
    } else if (!fullPolicyWindow) {
      rawEarned = (baseEntitlement * totalWindowDays) / Math.max(1, totalDaysInLeaveYear);
    } else {
      rawEarned = annualEntitlementForEmployee;
    }
  } else if (policy.accrualMethod === 'monthly_accrual') {
    // Monthly accrual based on completed months inside the policy window & after eligibility & effective date
    const effectiveMonthlyRate = baseEntitlement / 12;
    let earnedMonths = 0;
    for (let m = 0; m < 12; m++) {
      const mStart = addMonthsIso(leaveYearStart, m);
      const mEnd = addDaysIso(addMonthsIso(leaveYearStart, m + 1), -1);
      if (mEnd > effectiveAsOf) break;
      if (mEnd < effectiveAccrualStart) continue;
      if (effectiveAccrualStart <= mStart && mEnd <= windowEnd) {
        earnedMonths += 1;
      } else {
        const overlapS = effectiveAccrualStart > mStart ? effectiveAccrualStart : mStart;
        const overlapE = windowEnd < mEnd ? windowEnd : mEnd;
        if (overlapE >= overlapS) {
          const daysInMonth = daysBetweenInclusive(mStart, mEnd);
          const activeDays = daysBetweenInclusive(overlapS, overlapE);
          earnedMonths += activeDays / Math.max(1, daysInMonth);
        }
      }
    }
    rawEarned = effectiveMonthlyRate * earnedMonths;
    if (accrualAnchorDate > leaveYearStart && policy.prorationRule !== 'none') {
      rawEarned = Math.min(rawEarned, annualEntitlementForEmployee);
    }
  } else {
    // custom_schedule
    const milestones: LeaveCustomScheduleMilestone[] =
      Array.isArray(policy.customSchedule) && policy.customSchedule.length > 0
        ? policy.customSchedule
        : [
            { month: 1, day: 1, fraction: 0.25 },
            { month: 4, day: 1, fraction: 0.25 },
            { month: 7, day: 1, fraction: 0.25 },
            { month: 10, day: 1, fraction: 0.25 },
          ];
    const startYear = parseIsoDateParts(leaveYearStart)?.year ?? new Date().getUTCFullYear();
    let unlockedFraction = 0;
    for (const ms of milestones) {
      const candidateYear =
        ms.month >= (policy.leaveYearStartMonth || 1) ? startYear : startYear + 1;
      const msDate = makeIsoDate(candidateYear, ms.month, ms.day);
      if (msDate >= effectiveAccrualStart && msDate <= effectiveAsOf && msDate <= windowEnd) {
        unlockedFraction += Math.max(0, Number(ms.fraction) || 0);
      }
    }
    rawEarned = annualEntitlementForEmployee * Math.min(1, unlockedFraction);
  }

  return Math.max(0, rawEarned);
}

export interface AnnualLeaveCalculationResult {
  isConfigured: boolean;
  warning?: string;
  leaveYear: string;
  leaveYearStart: string;
  leaveYearEnd: string;
  policyId: string;
  policyName: string;
  employmentStartDate: string;
  leavePolicyEffectiveDate?: string;
  eligibilityDate: string;
  isWithinWaitingPeriod: boolean;
  openingBalance: number;
  earnedLeave: number;
  usedLeave: number;
  approvedAdjustments: number;
  expiredLeave: number;
  remainingBalance: number;
  annualEntitlementTarget: number;
}

/**
 * Pure calculation engine for Employee Annual Leave entitlement and balance.
 * - Never assumes a hardcoded 18-day default.
 * - Requires Employment Start Date & an active assigned Annual Leave Policy.
 * - Strictly enforces leavePolicyEffectiveDate so policy never accrues before its effective date.
 * - Strictly prevents carry-forward (openingBalance = 0 after year-end expiration).
 */
export function calculateAnnualLeaveEntitlement(params: {
  employee: Employee;
  policy?: AnnualLeavePolicy | null;
  asOfDate: string;
  existingBalance?: Partial<EmployeeLeaveBalance> | null;
  policyChangeLogs?: LeavePolicyChangeLog[];
  allPolicies?: AnnualLeavePolicy[];
}): AnnualLeaveCalculationResult {
  const { employee, policy, asOfDate, existingBalance, policyChangeLogs, allPolicies } = params;

  const fallbackYear = asOfDate.slice(0, 4) || String(new Date().getUTCFullYear());
  if (!employee.employmentStartDate || !parseIsoDateParts(employee.employmentStartDate)) {
    return {
      isConfigured: false,
      warning: 'Missing Employment Start Date. Update employee profile before accruing annual leave.',
      leaveYear: fallbackYear,
      leaveYearStart: `${fallbackYear}-01-01`,
      leaveYearEnd: `${fallbackYear}-12-31`,
      policyId: policy?.policyId || employee.annualLeavePolicyId || '',
      policyName: policy?.policyName || employee.annualLeavePolicyName || 'Not Assigned',
      employmentStartDate: employee.employmentStartDate || '',
      leavePolicyEffectiveDate: employee.leavePolicyEffectiveDate,
      eligibilityDate: '',
      isWithinWaitingPeriod: false,
      openingBalance: 0,
      earnedLeave: 0,
      usedLeave: existingBalance?.usedLeave ?? 0,
      approvedAdjustments: existingBalance?.approvedAdjustments ?? 0,
      expiredLeave: existingBalance?.expiredLeave ?? 0,
      remainingBalance: roundToTwoDecimals(
        (existingBalance?.openingBalance ?? 0) +
          (existingBalance?.approvedAdjustments ?? 0) -
          (existingBalance?.usedLeave ?? 0) -
          (existingBalance?.expiredLeave ?? 0)
      ),
      annualEntitlementTarget: 0,
    };
  }

  if (!policy) {
    return {
      isConfigured: false,
      warning: 'No Annual Leave Policy assigned. HR must configure and assign a policy first.',
      leaveYear: fallbackYear,
      leaveYearStart: `${fallbackYear}-01-01`,
      leaveYearEnd: `${fallbackYear}-12-31`,
      policyId: '',
      policyName: 'Unassigned',
      employmentStartDate: employee.employmentStartDate,
      leavePolicyEffectiveDate: employee.leavePolicyEffectiveDate,
      eligibilityDate: employee.employmentStartDate,
      isWithinWaitingPeriod: false,
      openingBalance: 0,
      earnedLeave: 0,
      usedLeave: existingBalance?.usedLeave ?? 0,
      approvedAdjustments: existingBalance?.approvedAdjustments ?? 0,
      expiredLeave: existingBalance?.expiredLeave ?? 0,
      remainingBalance: 0,
      annualEntitlementTarget: 0,
    };
  }

  const period = resolveLeaveYearPeriod(
    asOfDate,
    policy.leaveYearStartMonth || 1,
    policy.leaveYearStartDay || 1
  );

  const policyEffectiveDate =
    employee.leavePolicyEffectiveDate && parseIsoDateParts(employee.leavePolicyEffectiveDate)
      ? employee.leavePolicyEffectiveDate.trim()
      : undefined;

  // If this leave year is already closed/expired, preserve its final expired record immutably
  if (existingBalance?.isExpiredClosed) {
    const opening = roundToTwoDecimals(existingBalance.openingBalance ?? 0);
    const earned = roundToTwoDecimals(existingBalance.earnedLeave ?? 0);
    const used = roundToTwoDecimals(existingBalance.usedLeave ?? 0);
    const adjustments = roundToTwoDecimals(existingBalance.approvedAdjustments ?? 0);
    const expired = roundToTwoDecimals(existingBalance.expiredLeave ?? 0);
    const remaining = roundToTwoDecimals(opening + earned + adjustments - used - expired);
    return {
      isConfigured: true,
      leaveYear: period.leaveYear,
      leaveYearStart: period.leaveYearStart,
      leaveYearEnd: period.leaveYearEnd,
      policyId: policy.policyId,
      policyName: policy.policyName,
      employmentStartDate: employee.employmentStartDate,
      leavePolicyEffectiveDate: policyEffectiveDate,
      eligibilityDate: calculateEligibilityStartDate(employee.employmentStartDate, policy),
      isWithinWaitingPeriod: false,
      openingBalance: opening,
      earnedLeave: earned,
      usedLeave: used,
      approvedAdjustments: adjustments,
      expiredLeave: expired,
      remainingBalance: remaining,
      annualEntitlementTarget: resolveEffectiveEntitlementDays(policy, employee.employmentStartDate, asOfDate),
    };
  }

  const eligibilityDate = calculateEligibilityStartDate(employee.employmentStartDate, policy);
  const cappedAsOf = asOfDate > period.leaveYearEnd ? period.leaveYearEnd : asOfDate;
  const isWithinWaitingPeriod = cappedAsOf < eligibilityDate && cappedAsOf >= employee.employmentStartDate;

  // Check if there was a mid-year policy switch inside this leave year
  const relevantSwitches = (policyChangeLogs || [])
    .filter(
      (log) =>
        log.employeeId === employee.employeeId &&
        log.effectiveDate > period.leaveYearStart &&
        log.effectiveDate <= cappedAsOf &&
        Boolean(log.previousPolicyId)
    )
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));

  const isBeforePolicyEffectiveDate = Boolean(
    policyEffectiveDate && cappedAsOf < policyEffectiveDate && relevantSwitches.length === 0
  );

  let rawEarned = 0;
  if (relevantSwitches.length > 0 && allPolicies && allPolicies.length > 0) {
    const policyMap = new Map(allPolicies.map((p) => [p.policyId, p]));
    let cursorStart = period.leaveYearStart > employee.employmentStartDate ? period.leaveYearStart : employee.employmentStartDate;
    for (let i = 0; i < relevantSwitches.length; i++) {
      const sw = relevantSwitches[i];
      const prevPolicy = sw.previousPolicyId ? policyMap.get(sw.previousPolicyId) : undefined;
      const preEnd = addDaysIso(sw.effectiveDate, -1);
      if (prevPolicy && preEnd >= cursorStart) {
        rawEarned += computeSinglePolicyAccrualForWindow({
          policy: prevPolicy,
          employmentStartDate: employee.employmentStartDate,
          leaveYearStart: period.leaveYearStart,
          leaveYearEnd: period.leaveYearEnd,
          windowStart: cursorStart,
          windowEnd: preEnd,
          isSplitWindow: true,
        });
      }
      cursorStart = sw.effectiveDate;
    }
    rawEarned += computeSinglePolicyAccrualForWindow({
      policy,
      employmentStartDate: employee.employmentStartDate,
      policyEffectiveDate: cursorStart,
      leaveYearStart: period.leaveYearStart,
      leaveYearEnd: period.leaveYearEnd,
      windowStart: cursorStart,
      windowEnd: cappedAsOf,
      isSplitWindow: true,
    });
  } else {
    const singleWindowStart =
      policyEffectiveDate && policyEffectiveDate > period.leaveYearStart
        ? policyEffectiveDate
        : period.leaveYearStart;
    rawEarned = computeSinglePolicyAccrualForWindow({
      policy,
      employmentStartDate: employee.employmentStartDate,
      policyEffectiveDate,
      leaveYearStart: period.leaveYearStart,
      leaveYearEnd: period.leaveYearEnd,
      windowStart: singleWindowStart,
      windowEnd: cappedAsOf,
    });
  }

  let earnedLeave = roundLeaveDays(rawEarned, policy.roundingRule);

  // Enforce no carry-forward rule: openingBalance is always 0
  const openingBalance = 0;
  const usedLeave = roundToTwoDecimals(existingBalance?.usedLeave ?? 0);
  const approvedAdjustments = roundToTwoDecimals(existingBalance?.approvedAdjustments ?? 0);
  const expiredLeave = roundToTwoDecimals(existingBalance?.expiredLeave ?? 0);

  // Optional maximum available balance cap
  if (
    policy.maxAvailableBalance !== undefined &&
    policy.maxAvailableBalance !== null &&
    Number.isFinite(policy.maxAvailableBalance)
  ) {
    const cap = Math.max(0, policy.maxAvailableBalance);
    const uncappedRemaining = openingBalance + earnedLeave + approvedAdjustments - usedLeave - expiredLeave;
    if (uncappedRemaining > cap) {
      const excess = uncappedRemaining - cap;
      earnedLeave = Math.max(0, roundToTwoDecimals(earnedLeave - excess));
    }
  }

  const remainingBalance = roundToTwoDecimals(
    openingBalance + earnedLeave + approvedAdjustments - usedLeave - expiredLeave
  );

  return {
    isConfigured: policy.status === 'active',
    warning:
      policy.status !== 'active'
        ? `Assigned policy "${policy.policyName}" is currently Inactive.`
        : isBeforePolicyEffectiveDate
        ? `Assigned policy takes effect on ${policyEffectiveDate}. Annual leave accrues starting from the Policy Effective Date.`
        : isWithinWaitingPeriod
        ? `Employee is within waiting period until ${eligibilityDate}.`
        : undefined,
    leaveYear: period.leaveYear,
    leaveYearStart: period.leaveYearStart,
    leaveYearEnd: period.leaveYearEnd,
    policyId: policy.policyId,
    policyName: policy.policyName,
    employmentStartDate: employee.employmentStartDate,
    leavePolicyEffectiveDate: policyEffectiveDate,
    eligibilityDate,
    isWithinWaitingPeriod,
    openingBalance,
    earnedLeave,
    usedLeave,
    approvedAdjustments,
    expiredLeave,
    remainingBalance,
    annualEntitlementTarget: resolveEffectiveEntitlementDays(policy, employee.employmentStartDate, cappedAsOf),
  };
}

export interface LeaveBalanceEvaluation {
  canApprove: boolean;
  isAnnualLeave: boolean;
  availableBalance: number;
  requestedDays: number;
  shortageDays: number;
  requiresSplitDecision: boolean;
  suggestedPaidAnnualDays: number;
  suggestedUnpaidDays: number;
  error?: string;
}

/**
 * Evaluates a Leave Request against the employee's available balance.
 * Prevents silently granting extra paid annual leave when balance is insufficient.
 */
export function evaluateLeaveRequestBalance(params: {
  leaveType: LeaveType;
  totalDays: number;
  availableBalance: number;
  splitPaidAnnualDays?: number;
  splitUnpaidDays?: number;
  isConfiguredPolicy?: boolean;
}): LeaveBalanceEvaluation {
  const {
    leaveType,
    totalDays,
    availableBalance,
    splitPaidAnnualDays,
    splitUnpaidDays,
    isConfiguredPolicy = true,
  } = params;

  const requested = roundToTwoDecimals(totalDays);
  const available = Math.max(0, roundToTwoDecimals(availableBalance));

  if (requested <= 0) {
    return {
      canApprove: false,
      isAnnualLeave: leaveType === 'annual',
      availableBalance: available,
      requestedDays: requested,
      shortageDays: 0,
      requiresSplitDecision: false,
      suggestedPaidAnnualDays: 0,
      suggestedUnpaidDays: 0,
      error: 'Requested leave days must be greater than 0.',
    };
  }

  if (leaveType !== 'annual') {
    return {
      canApprove: true,
      isAnnualLeave: false,
      availableBalance: available,
      requestedDays: requested,
      shortageDays: 0,
      requiresSplitDecision: false,
      suggestedPaidAnnualDays: 0,
      suggestedUnpaidDays: leaveType === 'unpaid' ? requested : 0,
    };
  }

  if (!isConfiguredPolicy) {
    return {
      canApprove: false,
      isAnnualLeave: true,
      availableBalance: available,
      requestedDays: requested,
      shortageDays: requested,
      requiresSplitDecision: false,
      suggestedPaidAnnualDays: 0,
      suggestedUnpaidDays: requested,
      error: 'Employee has no valid Annual Leave Policy or Employment Start Date configured.',
    };
  }

  const shortage = Math.max(0, roundToTwoDecimals(requested - available));
  if (shortage === 0) {
    return {
      canApprove: true,
      isAnnualLeave: true,
      availableBalance: available,
      requestedDays: requested,
      shortageDays: 0,
      requiresSplitDecision: false,
      suggestedPaidAnnualDays: requested,
      suggestedUnpaidDays: 0,
    };
  }

  // If HR explicitly provided split Paid Annual + Unpaid quantities that sum cleanly and stay within available
  if (
    splitPaidAnnualDays !== undefined &&
    splitUnpaidDays !== undefined &&
    Number.isFinite(splitPaidAnnualDays) &&
    Number.isFinite(splitUnpaidDays)
  ) {
    const paidPart = roundToTwoDecimals(splitPaidAnnualDays);
    const unpaidPart = roundToTwoDecimals(splitUnpaidDays);
    if (paidPart < 0 || unpaidPart < 0) {
      return {
        canApprove: false,
        isAnnualLeave: true,
        availableBalance: available,
        requestedDays: requested,
        shortageDays: shortage,
        requiresSplitDecision: true,
        suggestedPaidAnnualDays: available,
        suggestedUnpaidDays: shortage,
        error: 'Split leave days cannot be negative.',
      };
    }
    if (paidPart > available + 1e-6) {
      return {
        canApprove: false,
        isAnnualLeave: true,
        availableBalance: available,
        requestedDays: requested,
        shortageDays: shortage,
        requiresSplitDecision: true,
        suggestedPaidAnnualDays: available,
        suggestedUnpaidDays: shortage,
        error: `Paid Annual Leave (${paidPart} days) exceeds Available Balance (${available} days).`,
      };
    }
    if (Math.abs(paidPart + unpaidPart - requested) > 0.01) {
      return {
        canApprove: false,
        isAnnualLeave: true,
        availableBalance: available,
        requestedDays: requested,
        shortageDays: shortage,
        requiresSplitDecision: true,
        suggestedPaidAnnualDays: available,
        suggestedUnpaidDays: shortage,
        error: `Paid (${paidPart}) + Unpaid (${unpaidPart}) must equal total requested (${requested}) days.`,
      };
    }
    return {
      canApprove: true,
      isAnnualLeave: true,
      availableBalance: available,
      requestedDays: requested,
      shortageDays: shortage,
      requiresSplitDecision: false,
      suggestedPaidAnnualDays: paidPart,
      suggestedUnpaidDays: unpaidPart,
    };
  }

  return {
    canApprove: false,
    isAnnualLeave: true,
    availableBalance: available,
    requestedDays: requested,
    shortageDays: shortage,
    requiresSplitDecision: true,
    suggestedPaidAnnualDays: available,
    suggestedUnpaidDays: shortage,
    error: `Insufficient Annual Leave balance. Available: ${available} days, Requested: ${requested} days, Shortage: ${shortage} days.`,
  };
}

/**
 * Aggregates approved leave days per payroll month for an employee (excluding pending/rejected/cancelled requests).
 */
export function aggregateEmployeeLeaveDaysForMonth(
  requests: LeaveRequest[],
  employeeId: string,
  monthId: string
): {
  approvedPaidAnnualDays: number;
  approvedOtherPaidDays: number;
  approvedUnpaidDays: number;
} {
  let paidAnnual = 0;
  let otherPaid = 0;
  let unpaid = 0;

  for (const req of requests) {
    if (req.employeeId !== employeeId || req.status !== 'approved') continue;
    const daysInMonth = countLeaveDaysInMonth(req.startDate, req.endDate, req.totalDays, monthId);
    if (daysInMonth <= 0) continue;

    if (req.leaveType === 'annual') {
      if (
        req.approvedPaidAnnualDays !== undefined ||
        req.approvedUnpaidDays !== undefined
      ) {
        const total = Math.max(0.01, req.totalDays);
        const paidPortion = req.approvedPaidAnnualDays ?? req.totalDays;
        const unpaidPortion = req.approvedUnpaidDays ?? 0;
        paidAnnual += roundToTwoDecimals((daysInMonth * paidPortion) / total);
        unpaid += roundToTwoDecimals((daysInMonth * unpaidPortion) / total);
      } else if (req.isPaidLeave) {
        paidAnnual += daysInMonth;
      } else {
        unpaid += daysInMonth;
      }
    } else if (req.leaveType === 'unpaid' || !req.isPaidLeave) {
      unpaid += daysInMonth;
    } else {
      otherPaid += daysInMonth;
    }
  }

  return {
    approvedPaidAnnualDays: roundToTwoDecimals(paidAnnual),
    approvedOtherPaidDays: roundToTwoDecimals(otherPaid),
    approvedUnpaidDays: roundToTwoDecimals(unpaid),
  };
}

/**
 * Generates an explicit HR Migration Preview before initializing existing employees into a leave policy.
 */
export function buildLeaveMigrationPreview(params: {
  employees: Employee[];
  policies: AnnualLeavePolicy[];
  existingBalances: EmployeeLeaveBalance[];
  asOfDate: string;
  targetPolicyId?: string;
}): LeaveMigrationPreviewItem[] {
  const { employees, policies, existingBalances, asOfDate, targetPolicyId } = params;
  const policyMap = new Map(policies.map((p) => [p.policyId, p]));
  const targetPolicy = targetPolicyId ? policyMap.get(targetPolicyId) : undefined;

  return employees
    .filter((e) => e.status === 'active')
    .map((emp) => {
      const assignedPolicy =
        (emp.annualLeavePolicyId ? policyMap.get(emp.annualLeavePolicyId) : undefined) || targetPolicy;
      const period = resolveLeaveYearPeriod(
        asOfDate,
        assignedPolicy?.leaveYearStartMonth || 1,
        assignedPolicy?.leaveYearStartDay || 1
      );
      const existing = existingBalances.find(
        (b) => b.employeeId === emp.employeeId && b.leaveYear === period.leaveYear
      );

      if (!emp.employmentStartDate || !parseIsoDateParts(emp.employmentStartDate)) {
        return {
          employeeId: emp.employeeId,
          employeeName: emp.employeeName,
          employmentStartDate: '',
          assignedPolicyId: assignedPolicy?.policyId || '',
          assignedPolicyName: assignedPolicy?.policyName || 'Not Assigned',
          leaveYear: period.leaveYear,
          openingBalance: 0,
          earnedLeave: 0,
          usedLeave: existing?.usedLeave ?? 0,
          remainingBalance: 0,
          status: 'missing_start_date',
          warning: 'Employment Start Date missing on Employee Profile.',
        };
      }

      if (!assignedPolicy) {
        return {
          employeeId: emp.employeeId,
          employeeName: emp.employeeName,
          employmentStartDate: emp.employmentStartDate,
          assignedPolicyId: '',
          assignedPolicyName: 'Not Assigned',
          leaveYear: period.leaveYear,
          openingBalance: 0,
          earnedLeave: 0,
          usedLeave: existing?.usedLeave ?? 0,
          remainingBalance: 0,
          status: 'missing_policy',
          warning: 'Select a policy to assign or assign on Employee Profile.',
        };
      }

      const calc = calculateAnnualLeaveEntitlement({
        employee: {
          ...emp,
          annualLeavePolicyId: assignedPolicy.policyId,
          annualLeavePolicyName: assignedPolicy.policyName,
        },
        policy: assignedPolicy,
        asOfDate,
        existingBalance: existing,
      });

      return {
        employeeId: emp.employeeId,
        employeeName: emp.employeeName,
        employmentStartDate: emp.employmentStartDate,
        assignedPolicyId: assignedPolicy.policyId,
        assignedPolicyName: assignedPolicy.policyName,
        leaveYear: calc.leaveYear,
        openingBalance: calc.openingBalance,
        earnedLeave: calc.earnedLeave,
        usedLeave: calc.usedLeave,
        remainingBalance: calc.remainingBalance,
        status: existing ? 'already_initialized' : 'ready',
        warning: calc.warning,
      };
    });
}

/**
 * Generates the mandatory Year-End Expiration Preview table enforcing No Carry-Forward (New Opening Balance = 0).
 */
export function buildLeaveExpirationPreview(params: {
  employees: Employee[];
  policies: AnnualLeavePolicy[];
  balances: EmployeeLeaveBalance[];
  expirationRuns: LeaveExpirationRun[];
  previousLeaveYear: string;
}): LeaveExpirationPreviewItem[] {
  const { employees, policies, balances, expirationRuns, previousLeaveYear } = params;
  const policyMap = new Map(policies.map((p) => [p.policyId, p]));
  const empMap = new Map(employees.map((e) => [e.employeeId, e]));
  const runSet = new Set(
    expirationRuns
      .filter((r) => r.previousLeaveYear === previousLeaveYear)
      .map((r) => r.employeeId)
  );

  return balances
    .filter((b) => b.leaveYear === previousLeaveYear)
    .map((bal) => {
      const policy = policyMap.get(bal.policyId);
      const emp = empMap.get(bal.employeeId);
      const nextPeriod = getNextLeaveYearPeriod(
        previousLeaveYear,
        policy?.leaveYearStartMonth || 1,
        policy?.leaveYearStartDay || 1
      );
      const alreadyExpired = bal.isExpiredClosed || runSet.has(bal.employeeId);
      const currentRemaining = Math.max(0, roundToTwoDecimals(bal.remainingBalance));

      return {
        employeeId: bal.employeeId,
        employeeName: emp?.employeeName || bal.employeeName,
        previousLeaveYear,
        remainingBalance: alreadyExpired ? 0 : currentRemaining,
        daysToExpire: alreadyExpired ? roundToTwoDecimals(bal.expiredLeave) : currentRemaining,
        newLeaveYear: nextPeriod.leaveYear,
        newOpeningBalance: 0, // Strictly zero carry-forward
        alreadyExpired,
        policyId: bal.policyId,
        policyName: policy?.policyName || bal.policyName,
      };
    });
}
