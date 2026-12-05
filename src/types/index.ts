export type Language = 'en' | 'zh';

export type EmployeeStatus = 'active' | 'inactive';
export type PayrollStatus = 'draft' | 'imported' | 'confirmed' | 'locked';

export type TelegramBindingStatus = 'registered' | 'not_registered' | 'invalid_chat_id';
export type MessageStatus = 'not_sent' | 'sending' | 'sent' | 'failed';
export type ConfirmationStatus = 'pending' | 'confirmed' | 'disputed' | 'locked';

export type AdminStatus = 'active' | 'disabled';

export type BuiltInAdminRole = 'superadmin' | 'hr_manager' | 'hr_staff' | 'viewer';
export type AdminRoleValue = BuiltInAdminRole | (string & {});

export interface RoleDefinition {
  id?: string;
  roleId: string;
  name: string;
  description?: string;
  permissions: string[];
  isSystem?: boolean;
  isReadOnly?: boolean;
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface Admin {
  id?: string;
  email: string;
  name?: string;
  role: AdminRoleValue;
  status?: AdminStatus;
  /** @deprecated Legacy field ignored by centralized RBAC; permissions come strictly from RoleDefinition */
  permissions?: string[];
  skipEmailVerification?: boolean;
  createdBySuperAdmin?: boolean;
  authProvisionedBy?: string;
  createdAt?: string;
  updatedAt?: string;
  updatedBy?: string;
  disabledAt?: string;
}

export interface Employee {
  id?: string; // Firestore doc ID
  employeeId: string; // Business unique ID, e.g. EMP001
  employeeName: string; // Supports Khmer Unicode, Chinese, English
  idNumber?: string; // ID / Passport No. (证件号, Col C)
  position: string; // Primary role/title field
  department?: string; // Backward compatibility for existing records
  telegramUsername: string; // e.g. @john_doe
  telegramChatId: string; // Manually entered numeric Telegram Chat ID
  abaAccount: string;
  abaAccountName: string;
  status: EmployeeStatus;
  employmentStartDate?: string; // Official hire/start date YYYY-MM-DD
  employeeGroup?: string; // Optional employee group/eligibility tier
  annualLeavePolicyId?: string;
  annualLeavePolicyName?: string;
  leavePolicyEffectiveDate?: string; // YYYY-MM-DD
  leaveBalanceInitialized?: boolean;
  createdDate: string;
  updatedDate: string;
  updatedBy?: string;
  isDemo?: boolean;
}

export interface PayrollMonth {
  id?: string;
  monthId: string; // e.g. 2026-11
  title: string; // e.g. November 2026
  year: number;
  month: number;
  status: PayrollStatus;
  totalEmployees: number;
  totalAmount: number; // in USD
  createdDate: string;
  updatedDate: string;
}

export type CustomSalaryItemSystemType = 'salary_tax' | 'social_security';

export interface CustomSalaryItem {
  id: string;
  label: string;
  description?: string;
  amount: number;
  systemType?: CustomSalaryItemSystemType;
  rateDisplay?: string; // CMS-only display (e.g. "5%", "Fixed") — never shown in Telegram
  isManualOverride?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type TaxCalculationMethod = 'progressive_marginal' | 'flat_bracket';

export interface SalaryTaxBracket {
  id: string;
  minKhr: number;
  maxKhr: number | null; // null means open-ended ("Above ...")
  ratePercent: number;
}

export type SocialSecurityMode = 'fixed_usd' | 'percentage';

export interface SocialSecurityConfig {
  enabled: boolean;
  label: string; // Default: "បសស"
  mode: SocialSecurityMode;
  amountUsd: number;
  ratePercent: number;
}

export interface PayrollTaxSettings {
  id?: string;
  exchangeRateKhr: number; // Default: 4000 (1 USD = 4,000 KHR)
  salaryTaxEnabled: boolean;
  taxCalculationMethod: TaxCalculationMethod;
  taxBrackets: SalaryTaxBracket[];
  socialSecurity: SocialSecurityConfig;
  updatedDate?: string;
  updatedBy?: string;
}

export interface PayrollTaxSnapshot {
  exchangeRateKhr: number;
  salaryTaxEnabled: boolean;
  taxCalculationMethod: TaxCalculationMethod;
  taxBrackets: SalaryTaxBracket[];
  socialSecurity: SocialSecurityConfig;
  appliedTaxRatePercent?: number | null;
  taxableIncomeKhr?: number;
  taxOverridden?: boolean;
  taxRemoved?: boolean;
  socialSecurityOverridden?: boolean;
  socialSecurityRemoved?: boolean;
  snapshotAt?: string;
}

export type OvertimeUnit = 'day' | 'hour';

export interface OvertimeRecord {
  id: string;
  type: string;
  unit: OvertimeUnit;
  quantity: number;
  rate: number;
  total: number;
  createdAt: string;
  updatedAt: string;
}

export interface PayrollLeaveSummary {
  expectedAttendance: number;
  actualAttendance: number;
  approvedPaidAnnualDays: number;
  approvedOtherPaidDays: number;
  approvedUnpaidDays: number;
  paidDays: number;
  unpaidDays: number;
  dailyWageUsed: number;
  earnedBasicSalary: number;
  monthlyBasicSalary: number;
  leaveAdjustedAt?: string;
  leaveIntegrationEnabled: boolean;
}

export interface PayrollRecord {
  id?: string;
  payrollRecordId: string;
  employeeId: string;
  payrollMonth: string; // e.g. 2026-11
  employeeName: string;
  position: string; // Primary role/title field
  department?: string; // Backward compatibility for existing records
  telegramUsername?: string;
  telegramChatId: string;
  telegramBindingStatus?: TelegramBindingStatus;
  netSalary: number; // USD
  salaryFields: Record<string, string | number | null>; // Columns B to AC original fields
  customAllowances?: CustomSalaryItem[];
  customDeductions?: CustomSalaryItem[];
  overtimeRecords?: OvertimeRecord[];
  leaveSummary?: PayrollLeaveSummary;
  taxSnapshot?: PayrollTaxSnapshot;
  messageStatus: MessageStatus;
  messageSentAt?: string;
  messageError?: string;
  telegramMessageId?: number;
  confirmationStatus: ConfirmationStatus;
  confirmedAt?: string;
  confirmedByChatId?: string;
  disputeRemark?: string;
  disputedAt?: string;
  unlockedAt?: string;
  unlockedBy?: string;
  unlockReason?: string;
  createdDate: string;
  updatedDate: string;
}

export interface HrContactSettings {
  displayName: string;
  telegramUsername: string;
  description?: string;
  isEnabled: boolean;
}

export interface TelegramSettings {
  id?: string;
  botToken?: string;
  botUsername?: string;
  botName?: string;
  webhookUrl?: string;
  webhookSecret?: string;
  publicCmsUrl?: string;
  isActive: boolean;
  hrContact?: HrContactSettings;
  updatedDate?: string;
  updatedBy?: string;
}

export interface MessageLog {
  id?: string;
  logId: string;
  payrollRecordId?: string;
  employeeId: string;
  payrollMonth: string;
  telegramChatId?: string;
  status: MessageStatus;
  error?: string;
  timestamp: string;
}

export interface ConfirmationRecord {
  id?: string;
  confirmationId: string;
  payrollRecordId: string;
  employeeId: string;
  telegramChatId?: string;
  status: ConfirmationStatus;
  remark?: string;
  confirmedAt: string;
}

export interface AuditLog {
  id?: string;
  logId: string;
  adminEmail: string;
  action: string;
  details: string;
  timestamp: string;
}

export interface ParsedSalaryRow {
  rowNumber: number;
  employeeId: string;
  employeeName: string;
  position: string;
  department?: string;
  payrollMonth?: string;
  telegramUsername?: string;
  uploadedTelegramChatId?: string;
  telegramBindingStatus?: TelegramBindingStatus;
  telegramConflictWarning?: string;
  netSalary: number;
  totalIncome?: number;
  totalDeductions?: number;
  earnedBasicSalary?: number;
  totalOvertime?: number;
  totalAllowances?: number;
  salaryTaxAmount?: number;
  socialSecurityAmount?: number;
  expectedAttendance?: number | null;
  actualAttendance?: number | null;
  unpaidLeaveDays?: number | null;
  importNotes?: string;
  fields: Record<string, string | number | null>;
  customAllowances?: CustomSalaryItem[];
  customDeductions?: CustomSalaryItem[];
  overtimeRecords?: OvertimeRecord[];
  taxSnapshot?: PayrollTaxSnapshot;
  matchedEmployee?: Employee;
  isDuplicate?: boolean;
  isLockedProtected?: boolean;
  existingConfirmationStatus?: ConfirmationStatus;
  validationErrors: string[];
  isValid: boolean;
}

export interface TelegramUpdate {
  id?: string;
  updateId: number;
  chatId?: string;
  command?: string;
  processedAt: string;
}

// ---------------------- ANNUAL LEAVE MANAGEMENT TYPES ----------------------

export type LeaveType = 'annual' | 'unpaid' | 'sick' | 'other';
export type AccrualMethod = 'annual_allocation' | 'monthly_accrual' | 'custom_schedule';
export type LeaveAccrualMethod = AccrualMethod;
export type AccrualFrequency = 'yearly' | 'monthly' | 'quarterly' | 'custom';
export type LeaveAccrualFrequency = AccrualFrequency;
export type LeaveEligibilityStartRule = 'hire_date' | 'after_waiting_period';
export type LeaveProrationRule = 'none' | 'calendar_days' | 'monthly_prorate';
export type LeaveRoundingRule =
  | 'none'
  | 'nearest_half'
  | 'floor_half'
  | 'ceil_half'
  | 'nearest_whole'
  | 'floor_whole';

export interface LeavePolicyTenureRule {
  minYears: number;
  maxYears?: number | null;
  entitlementDays: number;
}
export type LeaveTenureRule = LeavePolicyTenureRule;

export interface LeaveCustomScheduleMilestone {
  month: number; // 1..12
  day: number; // 1..31
  fraction: number; // e.g. 0.25 for 25%
}

export interface AnnualLeavePolicy {
  id?: string;
  policyId: string;
  policyName: string;
  description?: string;
  annualEntitlementDays: number;
  accrualMethod: AccrualMethod;
  accrualFrequency: AccrualFrequency;
  waitingPeriodDays?: number;
  waitingPeriodMonths?: number;
  eligibilityStartRule?: LeaveEligibilityStartRule;
  tenureRules?: LeavePolicyTenureRule[];
  leaveYearStartMonth: number; // 1-12
  leaveYearStartDay: number; // 1-31
  prorationRule: LeaveProrationRule;
  roundingRule: LeaveRoundingRule;
  allowCarryForward: false; // Unused annual leave expires at year-end (company policy)
  maxAvailableBalance?: number | null;
  customSchedule?: LeaveCustomScheduleMilestone[];
  applicableGroups?: string[];
  effectiveDate: string; // YYYY-MM-DD
  status: 'active' | 'inactive';
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
}

export interface EmployeeLeaveBalance {
  id?: string; // `${employeeId}_${leaveYear}`
  balanceId: string;
  employeeId: string;
  employeeName: string;
  leaveYear: string;
  leaveYearStart: string; // YYYY-MM-DD
  leaveYearEnd: string; // YYYY-MM-DD
  policyId: string;
  policyName: string;
  employmentStartDate?: string; // YYYY-MM-DD
  openingBalance: number; // Always 0 after expiration (no carry-forward)
  earnedLeave: number;
  usedLeave: number;
  approvedAdjustments: number;
  expiredLeave: number;
  remainingBalance: number;
  isExpiredClosed: boolean;
  expiredAt?: string;
  expiredBy?: string;
  closedAt?: string;
  asOfDate?: string; // YYYY-MM-DD
  lastCalculatedAt?: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface LeavePolicyChangeLog {
  id?: string;
  changeId: string;
  employeeId: string;
  employeeName: string;
  previousPolicyId?: string;
  previousPolicyName?: string;
  newPolicyId: string;
  newPolicyName: string;
  effectiveDate: string; // YYYY-MM-DD
  changedBy: string;
  changedAt: string;
  reason: string;
}

export type LeaveRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface LeaveRequest {
  id?: string;
  requestId: string;
  employeeId: string;
  employeeName: string;
  leaveType: LeaveType;
  leaveYear: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  totalDays: number;
  isPaidLeave: boolean;
  approvedPaidAnnualDays?: number;
  approvedUnpaidDays?: number;
  balanceShortageDays?: number;
  reason?: string;
  status: LeaveRequestStatus;
  affectedPayrollMonths?: string[]; // e.g. ["2026-11"]
  policyIdSnapshot?: string;
  policyNameSnapshot?: string;
  availableBalanceAtSubmit?: number;
  requestedBy?: string;
  requestedAt?: string;
  createdBy?: string;
  createdAt?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNotes?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  updatedAt: string;
}

export type LeaveTransactionType =
  | 'annual_accrual'
  | 'approved_leave'
  | 'manual_adjustment'
  | 'leave_expiration'
  | 'reversal';

export interface LeaveBalanceTransaction {
  id?: string;
  transactionId: string;
  employeeId: string;
  employeeName?: string;
  leaveType?: LeaveType;
  transactionType: LeaveTransactionType;
  daysDelta: number;
  balanceBefore: number;
  balanceAfter: number;
  days?: number;
  previousBalance?: number;
  newBalance?: number;
  relatedRequestId?: string;
  relatedLeaveRequestId?: string;
  leaveYear: string;
  effectiveDate?: string; // YYYY-MM-DD
  createdBy: string;
  createdAt: string;
  createdTimestamp?: string;
  reason: string;
  idempotencyKey?: string;
}

export interface LeaveExpirationRun {
  id?: string; // `${employeeId}_${previousLeaveYear}`
  runId: string;
  employeeId: string;
  employeeName: string;
  previousLeaveYear: string;
  newLeaveYear: string;
  expiredDays: number;
  newOpeningBalance: number; // Always 0
  executedBy: string;
  executedAt: string;
  status?: 'completed';
  confirmedBy?: string;
  confirmedAt?: string;
  transactionId?: string;
}

export interface LeaveMigrationPreviewItem {
  employeeId: string;
  employeeName: string;
  employmentStartDate: string;
  assignedPolicyId: string;
  assignedPolicyName: string;
  leaveYear: string;
  openingBalance: number;
  earnedLeave: number;
  usedLeave: number;
  remainingBalance: number;
  status: 'ready' | 'missing_start_date' | 'missing_policy' | 'already_initialized';
  warning?: string;
}

export interface LeaveExpirationPreviewItem {
  employeeId: string;
  employeeName: string;
  previousLeaveYear: string;
  remainingBalance: number;
  daysToExpire: number;
  newLeaveYear: string;
  newOpeningBalance: number; // 0
  alreadyExpired: boolean;
  policyId: string;
  policyName: string;
}


