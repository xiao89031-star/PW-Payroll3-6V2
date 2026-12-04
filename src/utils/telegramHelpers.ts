import { Employee, HrContactSettings, PayrollRecord } from '../types';
import {
  PAYROLL_KEYS,
  calculatePayrollBreakdown,
  parseNumericValue,
  resolveSalaryFieldValue,
} from './payrollCalculator';

/**
 * Escapes HTML special characters for Telegram HTML parse_mode.
 */
export function escapeTelegramHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Normalizes and validates a Telegram username (without leading @).
 * Returns empty string if missing or invalid so invalid t.me URLs are never generated.
 */
export function cleanTelegramUsername(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(t\.me|telegram\.me)\//i, '')
    .replace(/^@+/, '')
    .split(/[/?#]/)[0]
    .trim();
  if (!cleaned || !/^[a-zA-Z0-9_]{3,64}$/.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Builds the shared Telegram URL button from the single HR/Admin Contact Configuration.
 * Used as the single source of truth for both /start welcome and salary notifications.
 * Returns null if contact is disabled, label is empty, or username is missing/invalid.
 */
export function buildSharedContactButton(
  hrContact?: HrContactSettings | null
): { text: string; url: string } | null {
  if (!hrContact || !hrContact.isEnabled) {
    return null;
  }

  const rawLabel = (hrContact.displayName || '').trim();
  const cleanUsername = cleanTelegramUsername(hrContact.telegramUsername);

  if (!rawLabel || !cleanUsername) {
    return null;
  }

  // Ensure employee-facing Telegram buttons never display Khmer text even if legacy HR settings stored a Khmer label
  const label = /[\u1780-\u17FF]/.test(rawLabel) ? 'Contact HR' : rawLabel;

  return {
    text: label,
    url: `https://t.me/${cleanUsername}`,
  };
}

/**
 * Recognizes valid Telegram /start commands across Desktop, Android, and iOS clients,
 * including plain `/start`, bot-targeted `/start@BotUsername`, and deep-link `/start <payload>`.
 * Strips accidental invisible zero-width characters and whitespace without modifying normal text.
 */
export function isTelegramStartCommand(text?: string | null): boolean {
  if (!text || typeof text !== 'string') return false;
  const cleaned = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  return /^\/start(?:@[a-zA-Z0-9_]+)?(?:\s|$)/i.test(cleaned);
}

/**
 * Telegram Bot /start Welcome Message Format in English.
 * Short, clear, mobile-friendly, and free of unnecessary blank lines.
 */
export function buildWelcomeMessage(chatId: string): string {
  const cleanId = String(chatId || '').trim();
  return [
    `Welcome to Prime Way Payroll`,
    `Telegram ID: ${cleanId}`,
    `Please send this ID to HR.`,
  ].join('\n');
}

/**
 * HTML-formatted English welcome message for Telegram.
 * Wraps the numeric Telegram ID in <code>...</code> for easy one-tap copying.
 */
export function buildWelcomeMessageHtml(chatId: string): string {
  const safeId = escapeTelegramHtml(String(chatId || '').trim());
  return [
    `<b>Welcome to Prime Way Payroll</b>`,
    `Telegram ID: <code>${safeId}</code>`,
    `Please send this ID to HR.`,
  ].join('\n');
}

/**
 * Builds the vertical 2-row inline keyboard under the /start welcome message:
 * Row 1: [Copy ID] using Telegram Bot API CopyTextButton (copy_text) so tapping copies Telegram ID directly without sending extra messages.
 * Row 2: [<Shared Contact Display Name>] -> https://t.me/<username> (hidden if disabled or missing)
 */
export function buildWelcomeInlineKeyboard(
  chatId: string,
  hrContact?: HrContactSettings | null
): {
  inline_keyboard: Array<
    Array<{
      text: string;
      callback_data?: string;
      url?: string;
      copy_text?: { text: string };
    }>
  >;
} {
  const cleanId = String(chatId || '').trim();
  const rows: Array<
    Array<{
      text: string;
      callback_data?: string;
      url?: string;
      copy_text?: { text: string };
    }>
  > = [
    [
      cleanId
        ? { text: 'Copy ID', copy_text: { text: cleanId } }
        : { text: 'Copy ID', callback_data: 'copy_id:' },
    ],
  ];

  const contactBtn = buildSharedContactButton(hrContact);
  if (contactBtn) {
    rows.push([contactBtn]);
  }

  return { inline_keyboard: rows };
}

export const CONFIRMED_SALARY_BUTTON_TEXT = '☑️ Confirmed Salary';

/**
 * Builds the 2-row Telegram inline keyboard for salary notifications:
 * Row 1: [Details] [Confirm / ☑️ Confirmed Salary]
 * Row 2: [Contact HR] -> https://t.me/<username> (hidden if HR contact is disabled or missing)
 */
export function buildSalaryInlineKeyboard(
  recordId: string,
  hrContact?: HrContactSettings | null,
  isConfirmed: boolean = false
): { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> } {
  const safeRecordId = String(recordId || '').trim();
  const firstRow = [
    { text: 'Details', callback_data: `detail:${safeRecordId}` },
    isConfirmed
      ? { text: CONFIRMED_SALARY_BUTTON_TEXT, callback_data: `confirmed_done:${safeRecordId}` }
      : { text: 'Confirm', callback_data: `confirm:${safeRecordId}` },
  ];

  const rows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [firstRow];

  const contactBtn = buildSharedContactButton(hrContact);
  if (contactBtn) {
    rows.push([{ text: 'Contact HR', url: contactBtn.url }]);
  }

  return { inline_keyboard: rows };
}

/**
 * Builds the inline keyboard for Full Salary Details messages:
 * Row 1: [Confirm / ☑️ Confirmed Salary]
 * Row 2: [Contact HR] -> https://t.me/<username> (hidden if HR contact is disabled or missing)
 */
export function buildSalaryDetailInlineKeyboard(
  recordId: string,
  hrContact?: HrContactSettings | null,
  isConfirmed: boolean = false
): { inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>> } {
  const safeRecordId = String(recordId || '').trim();
  const firstRow = [
    isConfirmed
      ? { text: CONFIRMED_SALARY_BUTTON_TEXT, callback_data: `confirmed_done:${safeRecordId}` }
      : { text: 'Confirm', callback_data: `confirm:${safeRecordId}` },
  ];

  const rows: Array<Array<{ text: string; callback_data?: string; url?: string }>> = [firstRow];

  const contactBtn = buildSharedContactButton(hrContact);
  if (contactBtn) {
    rows.push([{ text: 'Contact HR', url: contactBtn.url }]);
  }

  return { inline_keyboard: rows };
}

function resolveSavedNetSalary(
  record: Pick<PayrollRecord, 'netSalary'> & {
    salaryFields?: PayrollRecord['salaryFields'];
    customAllowances?: PayrollRecord['customAllowances'];
    customDeductions?: PayrollRecord['customDeductions'];
    overtimeRecords?: PayrollRecord['overtimeRecords'];
  }
): number {
  const calc = calculatePayrollBreakdown(record.salaryFields, {
    customAllowances: record.customAllowances,
    customDeductions: record.customDeductions,
    overtimeRecords: record.overtimeRecords,
    fallbackNetSalary: record.netSalary,
  });
  if (calc.hasBreakdownInputs && !calc.calculationBlocked) {
    return calc.netSalary;
  }
  if (record.netSalary !== undefined && record.netSalary !== null && Number.isFinite(record.netSalary)) {
    return record.netSalary;
  }
  return parseNumericValue(resolveSalaryFieldValue(record.salaryFields, PAYROLL_KEYS.NET_SALARY)) ?? 0;
}

/**
 * Masks an ABA bank account number for Telegram privacy, exposing only the last 4 characters.
 * Example: "001233434" -> "******3434"
 */
export function maskAbaAccountNumber(rawAccount?: string | null): string | null {
  if (rawAccount === undefined || rawAccount === null) return null;
  const compact = String(rawAccount).trim().replace(/\s+/g, '');
  if (!compact) return null;
  if (compact.length < 4) {
    return '******';
  }
  return `******${compact.slice(-4)}`;
}

/**
 * Centralized English-only messages for the Telegram Salary Confirmation flow.
 */
export const TELEGRAM_CONFIRM_MESSAGES = {
  ALREADY_CONFIRMED: 'This salary has already been confirmed.',
  CONFIRMATION_FAILED: 'Unable to confirm your salary. Please try again.',
  RECORD_NOT_FOUND: 'Salary record not found. Please contact HR.',
  PROCESSING: 'Processing your salary confirmation. Please wait.',
  CONFIRMED_TOAST: 'Salary confirmed successfully.',
  CLOSED_TOAST: 'Salary confirmation closed.',
  EXPIRED: 'This confirmation request has expired. Please tap "Confirm" on your salary message again.',
  UNAUTHORIZED: 'Security verification failed: You are not authorized to confirm this salary record.',
} as const;

/**
 * Builds the English salary confirmation prompt message:
 * Confirm Salary + Payroll Month (MM-YYYY) + Net Salary ($0.00) + review reminder.
 */
export function buildCompactConfirmPromptText(
  record: Pick<PayrollRecord, 'payrollMonth' | 'netSalary'> & {
    payrollRecordId?: string;
    salaryFields?: PayrollRecord['salaryFields'];
    customAllowances?: PayrollRecord['customAllowances'];
    customDeductions?: PayrollRecord['customDeductions'];
    overtimeRecords?: PayrollRecord['overtimeRecords'];
  }
): string {
  const displayMonth = escapeTelegramHtml(
    formatTelegramPayrollMonth(
      record.payrollMonth || extractPayrollMonthFromRecordId(record.payrollRecordId)
    )
  );
  const netSalaryFormatted = formatUsdMoney(resolveSavedNetSalary(record));
  return [
    `<b>Confirm Salary</b>`,
    ``,
    `Are you sure you want to confirm your salary for ${displayMonth}?`,
    ``,
    `Net Salary: ${netSalaryFormatted}`,
    ``,
    `Please confirm only after reviewing your salary details.`,
  ].join('\n');
}

/**
 * Builds the English confirmation success message sent after salary confirmation succeeds.
 */
export function buildConfirmSalarySuccessText(
  record: Pick<PayrollRecord, 'payrollMonth' | 'netSalary'> & {
    payrollRecordId?: string;
    salaryFields?: PayrollRecord['salaryFields'];
    customAllowances?: PayrollRecord['customAllowances'];
    customDeductions?: PayrollRecord['customDeductions'];
    overtimeRecords?: PayrollRecord['overtimeRecords'];
  }
): string {
  const displayMonth = escapeTelegramHtml(
    formatTelegramPayrollMonth(
      record.payrollMonth || extractPayrollMonthFromRecordId(record.payrollRecordId)
    )
  );
  const netSalaryFormatted = formatUsdMoney(resolveSavedNetSalary(record));
  return [
    `<b>Salary Confirmed Successfully</b>`,
    ``,
    `Your salary for ${displayMonth} has been successfully confirmed.`,
    ``,
    `Net Salary: ${netSalaryFormatted}`,
    ``,
    `Thank you!`,
  ].join('\n');
}

export function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Builds the compact [Close] [Confirm] inline keyboard for the English salary confirmation popup.
 * Close is always on the LEFT; Confirm is always on the RIGHT.
 * Encodes target original message ID and detail-button flag when within Telegram's 64-byte callback_data limit,
 * or accepts pre-generated fallback tokens when recordId is unusually long.
 */
export function buildCompactConfirmPromptKeyboard(
  recordId: string,
  origMsgId?: number,
  hasDetailBtn: boolean = true,
  fallbackTokens?: { confirmCallbackData?: string; cancelCallbackData?: string }
): { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } {
  const safeRecordId = String(recordId || '').trim();
  const detailFlag = hasDetailBtn ? '1' : '0';
  const safeMsgId = origMsgId && origMsgId > 0 ? Math.floor(origMsgId) : 0;
  const directConfirm = `cf:${detailFlag}:${safeMsgId}:${safeRecordId}`;
  const directCancel = `cc:${safeRecordId}`;

  const confirmData =
    getUtf8ByteLength(directConfirm) <= 64
      ? directConfirm
      : (fallbackTokens?.confirmCallbackData || directConfirm.slice(0, 64));

  const cancelData =
    getUtf8ByteLength(directCancel) <= 64
      ? directCancel
      : (fallbackTokens?.cancelCallbackData || directCancel.slice(0, 64));

  return {
    inline_keyboard: [
      [
        { text: 'Close', callback_data: cancelData },
        { text: 'Confirm', callback_data: confirmData },
      ],
    ],
  };
}

/**
 * Parses callback payload from either `cf:{0|1}:{origMsgId}:{recordId}` or legacy `confirm_final:{recordId}`.
 */
export function parseConfirmFinalPayload(payload: string): {
  recordId: string;
  origMsgId?: number;
  hasDetailBtn: boolean;
} {
  const match = /^([01]):(\d+):(.+)$/.exec(payload);
  if (match) {
    const hasDetailBtn = match[1] === '1';
    const parsedMsgId = Number(match[2]);
    return {
      recordId: match[3],
      origMsgId: parsedMsgId > 0 ? parsedMsgId : undefined,
      hasDetailBtn,
    };
  }
  return {
    recordId: payload,
    origMsgId: undefined,
    hasDetailBtn: true,
  };
}

export type ParsedTelegramCallback =
  | { kind: 'copy_id'; action: 'copy_id' | 'copy_code'; payload: string }
  | { kind: 'confirmed_done'; action: 'confirmed_done'; recordId: string }
  | { kind: 'detail'; action: 'detail' | 'view_details'; recordId: string }
  | { kind: 'confirm_prompt'; action: 'confirm' | 'confirm_salary'; recordId: string }
  | { kind: 'confirm_cancel'; action: 'cc' | 'confirm_cancel'; recordId: string }
  | { kind: 'confirm_cancel_token'; action: 'cct'; token: string }
  | { kind: 'confirm_final'; action: 'cf' | 'confirm_final'; recordId: string; origMsgId?: number; hasDetailBtn: boolean }
  | { kind: 'confirm_final_token'; action: 'cft'; token: string }
  | { kind: 'report_problem'; action: 'report_problem'; recordId: string }
  | { kind: 'invalid' }
  | { kind: 'unknown'; action: string; payload: string };

/**
 * Strictly parses a Telegram inline button callback_data string into a mutually exclusive
 * discriminated union so every button action (Details, Confirm, Cancel, Final Confirm, etc.)
 * is routed independently with zero fallthrough or cross-action side effects.
 */
export function parseTelegramCallbackData(rawData?: string | null): ParsedTelegramCallback {
  const trimmed = String(rawData ?? '').trim();
  if (!trimmed) {
    return { kind: 'invalid' };
  }

  const colonIdx = trimmed.indexOf(':');
  const action = (colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx)).trim();
  const payload = (colonIdx === -1 ? '' : trimmed.slice(colonIdx + 1)).trim();

  if (!action) {
    return { kind: 'invalid' };
  }

  switch (action) {
    case 'copy_id':
    case 'copy_code':
      return { kind: 'copy_id', action, payload };
    case 'confirmed_done':
      return { kind: 'confirmed_done', action, recordId: payload };
    case 'detail':
    case 'view_details':
      return { kind: 'detail', action, recordId: payload };
    case 'confirm':
    case 'confirm_salary':
      return { kind: 'confirm_prompt', action, recordId: payload };
    case 'cc':
    case 'confirm_cancel':
      return { kind: 'confirm_cancel', action, recordId: payload };
    case 'cct':
      return { kind: 'confirm_cancel_token', action, token: payload };
    case 'cf':
    case 'confirm_final': {
      const parsed = parseConfirmFinalPayload(payload);
      return {
        kind: 'confirm_final',
        action,
        recordId: parsed.recordId.trim(),
        origMsgId: parsed.origMsgId,
        hasDetailBtn: parsed.hasDetailBtn,
      };
    }
    case 'cft':
      return { kind: 'confirm_final_token', action, token: payload };
    case 'report_problem':
      return { kind: 'report_problem', action, recordId: payload };
    default:
      return { kind: 'unknown', action, payload };
  }
}

/**
 * Redacts Telegram Bot Tokens and Bearer secrets before logging errors.
 */
export function sanitizeTelegramLog(input: unknown): string {
  const raw = input instanceof Error ? input.message : String(input || '');
  return raw
    .replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]')
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]');
}

const MONTH_INDEX_BY_NAME: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

/**
 * Extracts a YYYY-MM or MM-YYYY prefix from a payrollRecordId (e.g. "2026-12_EMP001" -> "2026-12").
 */
export function extractPayrollMonthFromRecordId(recordId?: string | null): string | undefined {
  const raw = String(recordId || '').trim();
  if (!raw) return undefined;
  const isoPrefix = /^(\d{4}[-/]\d{1,2})(?:_|$)/.exec(raw);
  if (isoPrefix) return isoPrefix[1];
  const mmPrefix = /^(\d{1,2}[-/]\d{4})(?:_|$)/.exec(raw);
  if (mmPrefix) return mmPrefix[1];
  return undefined;
}

/**
 * Formats any payroll month value (e.g. "2026-12", "2027-1", "2026-12-01", "12-2026", "December 2026", "December, 2026")
 * into consistent MM-YYYY format for all Telegram salary messages (e.g. "12-2026", "01-2027").
 * Never outputs English month names.
 */
export function formatTelegramPayrollMonth(monthInput?: string | null): string {
  const raw = String(monthInput || '').trim();
  if (!raw) return 'N/A';

  // Match YYYY-MM, YYYY-M, YYYY/MM, YYYY_MM, or YYYY-MM-DD...
  const isoMatch = /^(\d{4})[-/_](\d{1,2})(?:[-/_]\d{1,2}(?:[T\s].*)?)?$/.exec(raw);
  if (isoMatch) {
    const year = isoMatch[1];
    const monthNum = parseInt(isoMatch[2], 10);
    if (monthNum >= 1 && monthNum <= 12) {
      return `${String(monthNum).padStart(2, '0')}-${year}`;
    }
  }

  // Match MM-YYYY, M-YYYY, MM/YYYY, M/YYYY, MM_YYYY
  const mmYyyyMatch = /^(\d{1,2})[-/_](\d{4})$/.exec(raw);
  if (mmYyyyMatch) {
    const monthNum = parseInt(mmYyyyMatch[1], 10);
    const year = mmYyyyMatch[2];
    if (monthNum >= 1 && monthNum <= 12) {
      return `${String(monthNum).padStart(2, '0')}-${year}`;
    }
  }

  // Match "Month YYYY", "Month, YYYY", "Month-YYYY", or embedded "... December 2026 ..."
  const nameFirstMatch = /\b([A-Za-z]+)[\s,/-]+(\d{4})\b/.exec(raw);
  if (nameFirstMatch) {
    const monthNum = MONTH_INDEX_BY_NAME[nameFirstMatch[1].toLowerCase()];
    if (monthNum) {
      return `${String(monthNum).padStart(2, '0')}-${nameFirstMatch[2]}`;
    }
  }

  // Match "YYYY Month", "YYYY-Month", or embedded "... 2026 December ..."
  const yearFirstMatch = /\b(\d{4})[\s,/-]+([A-Za-z]+)\b/.exec(raw);
  if (yearFirstMatch) {
    const monthNum = MONTH_INDEX_BY_NAME[yearFirstMatch[2].toLowerCase()];
    if (monthNum) {
      return `${String(monthNum).padStart(2, '0')}-${yearFirstMatch[1]}`;
    }
  }

  return raw;
}

/**
 * Formats a month identifier into MM-YYYY for Telegram display.
 */
export function formatPayrollMonthTitle(monthId: string, _explicitTitle?: string): string {
  return formatTelegramPayrollMonth(monthId);
}

function formatUsdMoney(amount: number): string {
  return `$${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCountOrDays(val: unknown): string | null {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    const normalized = Math.round(val * 100) / 100;
    return Math.abs(normalized - Math.round(normalized)) < 1e-6
      ? String(Math.round(normalized))
      : String(normalized);
  }
  const trimmed = String(val).trim();
  if (trimmed === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      const normalized = Math.round(num * 100) / 100;
      return Math.abs(normalized - Math.round(normalized)) < 1e-6
        ? String(Math.round(normalized))
        : String(normalized);
    }
  }
  return trimmed;
}

function resolveOptionalText(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Formats the short, mobile-friendly English main Telegram salary notification summary.
 * Uses the centralized payroll calculation result for Net Salary consistency.
 */
export function formatTelegramSalaryNotification(
  record: PayrollRecord,
  options?: {
    employee?: Partial<Employee> | null;
    monthTitle?: string;
  }
): string {
  const emp = options?.employee;
  const displayMonth = escapeTelegramHtml(
    formatTelegramPayrollMonth(
      record.payrollMonth || extractPayrollMonthFromRecordId(record.payrollRecordId) || options?.monthTitle
    )
  );
  const rawName = resolveOptionalText(record.employeeName || emp?.employeeName);
  const displayName = escapeTelegramHtml(rawName || 'Employee');
  const rawEmpId = resolveOptionalText(record.employeeId || emp?.employeeId);
  const rawPosition = resolveOptionalText(
    record.position || emp?.position || record.department || emp?.department
  );

  const savedNet = resolveSavedNetSalary(record);
  const isConfirmed = record.confirmationStatus === 'confirmed';

  const infoLines: string[] = [
    `<b>Salary Summary</b>`,
    `• Name: ${displayName}`,
  ];
  if (rawEmpId) {
    infoLines.push(`• Employee ID: <code>${escapeTelegramHtml(rawEmpId)}</code>`);
  }
  if (rawPosition && rawPosition.toUpperCase() !== 'N/A') {
    infoLines.push(`• Position: ${escapeTelegramHtml(rawPosition)}`);
  }
  if (displayMonth && displayMonth !== 'N/A') {
    infoLines.push(`• Payroll Month: ${displayMonth}`);
  }

  return [
    `Hello <b>${displayName}</b>!`,
    `Your salary for <b>${displayMonth}</b> is ready for review.`,
    ``,
    ...infoLines,
    ``,
    `<b>Net Salary: ${formatUsdMoney(savedNet)}</b>`,
    isConfirmed
      ? `Status: Confirmed Salary`
      : `Please review your salary and tap "Confirm" if everything is correct.`,
  ].join('\n');
}

/**
 * Formats clean, mobile-friendly English Telegram Full Salary Details statement.
 * - Section A: Employee Information with masked ABA Account Number (last 4 digits only, e.g. ******3434).
 * - Section B: Earnings using centralized calculation results:
 *   - Basic Salary, Combined Attendance (Actual / Expected days), Earned Basic Salary (no daily wage)
 *   - Total Overtime only (hidden when 0; no individual items/hours/days/rates)
 *   - Total Allowances only (hidden when 0; no individual allowance items)
 *   - Total Earnings
 * - Section C: Deductions displaying all configured non-zero deduction items + Total Deductions (hidden when 0).
 * - Section D: Salary Summary (Total Earnings, Total Deductions, prominent Net Salary).
 */
export function formatTelegramSalaryDetails(
  record: PayrollRecord,
  _monthTitle?: string,
  options?: {
    employee?: Partial<Employee> | null;
  }
): string {
  const fields = record.salaryFields || {};
  const emp = options?.employee;
  const calc = calculatePayrollBreakdown(fields, {
    customAllowances: record.customAllowances,
    customDeductions: record.customDeductions,
    overtimeRecords: record.overtimeRecords,
    fallbackNetSalary: record.netSalary,
  });

  const displayMonth = formatTelegramPayrollMonth(
    record.payrollMonth || extractPayrollMonthFromRecordId(record.payrollRecordId) || _monthTitle
  );
  const rawName = resolveOptionalText(record.employeeName || emp?.employeeName);
  const displayName = escapeTelegramHtml(rawName || 'Employee');
  const rawEmpId = resolveOptionalText(record.employeeId || emp?.employeeId);
  const rawPosition = resolveOptionalText(
    record.position || emp?.position || record.department || emp?.department
  );

  const rawAbaAccount =
    resolveOptionalText(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ABA_ACCOUNT)) ||
    resolveOptionalText(emp?.abaAccount);
  const maskedAbaAccount = maskAbaAccountNumber(rawAbaAccount);
  const abaAccountName =
    resolveOptionalText(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ABA_NAME)) ||
    resolveOptionalText(emp?.abaAccountName);

  const employeeInfoLines: string[] = [
    `<b>A. Employee Information</b>`,
    `• Name: ${displayName}`,
  ];
  if (rawEmpId) {
    employeeInfoLines.push(`• Employee ID: <code>${escapeTelegramHtml(rawEmpId)}</code>`);
  }
  if (rawPosition && rawPosition.toUpperCase() !== 'N/A') {
    employeeInfoLines.push(`• Position: ${escapeTelegramHtml(rawPosition)}`);
  }
  if (displayMonth && displayMonth !== 'N/A') {
    employeeInfoLines.push(`• Payroll Month: ${escapeTelegramHtml(displayMonth)}`);
  }
  if (maskedAbaAccount) {
    employeeInfoLines.push(`• ABA Account: <code>${escapeTelegramHtml(maskedAbaAccount)}</code>`);
  }
  if (abaAccountName) {
    employeeInfoLines.push(`• ABA Account Name: ${escapeTelegramHtml(abaAccountName)}`);
  }

  const lines: string[] = [
    `<b>Prime Way – Full Salary Details</b>`,
    ``,
    ...employeeInfoLines,
  ];

  // B. Earnings
  // Always display essential Basic Salary, Attendance, and Earned Basic Salary.
  // Hide Daily Wage, individual overtime items/hours/days/rates, individual allowance items, and zero optional items.
  const earningsLines: string[] = [];
  if (calc.basicSalary !== null) {
    earningsLines.push(`• Basic Salary: ${formatUsdMoney(calc.basicSalary)}`);
  }

  const expectedDays = formatCountOrDays(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.EXPECTED_ATTENDANCE)
  );
  const actualDays = formatCountOrDays(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.ACTUAL_ATTENDANCE)
  );
  if (actualDays !== null && expectedDays !== null) {
    earningsLines.push(
      `• Attendance: ${escapeTelegramHtml(actualDays)} / ${escapeTelegramHtml(expectedDays)} days`
    );
  } else if (actualDays !== null) {
    earningsLines.push(`• Attendance: ${escapeTelegramHtml(actualDays)} days`);
  } else if (expectedDays !== null) {
    earningsLines.push(`• Attendance: ${escapeTelegramHtml(expectedDays)} days`);
  }

  if (calc.earnedBasicSalary !== null) {
    earningsLines.push(`• Earned Basic Salary: ${formatUsdMoney(calc.earnedBasicSalary)}`);
  }

  // Overtime: total amount only (hide when 0; never show items, hours, days, or rates)
  if (calc.totalOvertime > 0) {
    earningsLines.push(`• Overtime: ${formatUsdMoney(calc.totalOvertime)}`);
  }

  // Allowances: total amount only (hide when 0; never show individual allowance items)
  const storedTotalAllowances = parseNumericValue(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.TOTAL_ALLOWANCES)
  );
  const resolvedTotalAllowances = calc.hasBreakdownInputs
    ? calc.totalAllowances
    : (storedTotalAllowances ?? calc.totalAllowances);

  if (resolvedTotalAllowances > 0) {
    earningsLines.push(`• Allowances: ${formatUsdMoney(resolvedTotalAllowances)}`);
  }

  const storedGross = parseNumericValue(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.GROSS_SALARY)
  );
  const resolvedTotalIncome = calc.hasBreakdownInputs
    ? calc.totalIncome
    : (storedGross ?? calc.totalIncome);

  if (earningsLines.length > 0 || calc.hasBreakdownInputs || storedGross !== null) {
    earningsLines.push(`<b>Total Earnings: ${formatUsdMoney(resolvedTotalIncome)}</b>`);
    lines.push(``, `<b>B. Earnings</b>`, ...earningsLines);
  }

  // C. Deductions — show all non-zero configured deduction items + Total Deductions; hide empty/zero
  const deductionLines: string[] = [];
  if (calc.reserveFundDeduction !== null && calc.reserveFundDeduction > 0) {
    deductionLines.push(`• Reserve Fund: ${formatUsdMoney(calc.reserveFundDeduction)}`);
  }
  if (calc.equipmentDeduction !== null && calc.equipmentDeduction > 0) {
    deductionLines.push(`• Equipment: ${formatUsdMoney(calc.equipmentDeduction)}`);
  }
  if (calc.attendanceDeduction !== null && calc.attendanceDeduction > 0) {
    deductionLines.push(`• Attendance Deduction: ${formatUsdMoney(calc.attendanceDeduction)}`);
  }
  if (calc.businessDeduction !== null && calc.businessDeduction > 0) {
    deductionLines.push(`• Business Deduction: ${formatUsdMoney(calc.businessDeduction)}`);
  }
  if (calc.socialSecurityDeduction !== null && calc.socialSecurityDeduction > 0) {
    deductionLines.push(`• Social Security (NSSF): ${formatUsdMoney(calc.socialSecurityDeduction)}`);
  }
  if (calc.advanceSalary !== null && calc.advanceSalary > 0) {
    deductionLines.push(`• Advance Salary: ${formatUsdMoney(calc.advanceSalary)}`);
  }
  if (calc.salaryTax !== null && calc.salaryTax > 0) {
    deductionLines.push(`• Salary Tax: ${formatUsdMoney(calc.salaryTax)}`);
  }
  for (const item of calc.customDeductions) {
    if (item.amount > 0) {
      const rawItemLabel = String(item.label || '').trim();
      const displayItemLabel =
        item.systemType === 'social_security' && (!rawItemLabel || /[\u1780-\u17FF]/.test(rawItemLabel))
          ? 'Social Security (NSSF)'
          : rawItemLabel === 'បសស'
          ? 'Social Security (NSSF)'
          : item.systemType === 'salary_tax' && (!rawItemLabel || /[\u1780-\u17FF]/.test(rawItemLabel))
          ? 'Salary Tax'
          : rawItemLabel;
      deductionLines.push(`• ${escapeTelegramHtml(displayItemLabel)}: ${formatUsdMoney(item.amount)}`);
    }
  }

  const storedTotalDed = parseNumericValue(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.TOTAL_DEDUCTIONS)
  );
  const resolvedTotalDed = calc.hasBreakdownInputs
    ? calc.totalDeductions
    : (storedTotalDed ?? calc.totalDeductions);

  if (deductionLines.length > 0) {
    deductionLines.push(`<b>Total Deductions: ${formatUsdMoney(resolvedTotalDed)}</b>`);
    lines.push(``, `<b>C. Deductions</b>`, ...deductionLines);
  }

  // D. Salary Summary
  const authoritativeNet =
    calc.hasBreakdownInputs && !calc.calculationBlocked
      ? calc.netSalary
      : resolveSavedNetSalary(record);

  const summaryLines: string[] = [];
  if (calc.hasBreakdownInputs || storedGross !== null) {
    summaryLines.push(`• Total Earnings: ${formatUsdMoney(resolvedTotalIncome)}`);
  }
  if (resolvedTotalDed > 0) {
    summaryLines.push(`• Total Deductions: -${formatUsdMoney(resolvedTotalDed)}`);
  }
  summaryLines.push(`━━━━━━━━━━━━━━`);
  summaryLines.push(`<b>Net Salary: ${formatUsdMoney(authoritativeNet)}</b>`);

  lines.push(``, `<b>D. Salary Summary</b>`, ...summaryLines);
  lines.push(
    record.confirmationStatus === 'confirmed'
      ? `Status: Confirmed Salary`
      : `Please review your salary and tap "Confirm" if everything is correct.`
  );

  return lines.join('\n');
}
