import { MessageStatus, PayrollRecord } from '../types';

/**
 * Validates that a Telegram message_id returned by Telegram Bot API is a genuine positive integer.
 */
export function isValidTelegramMessageId(messageId: unknown): messageId is number {
  return (
    typeof messageId === 'number' &&
    Number.isInteger(messageId) &&
    Number.isFinite(messageId) &&
    messageId > 0
  );
}

/**
 * Returns true ONLY when a payroll record has genuinely been sent and confirmed delivered
 * by the Telegram Bot API for the specified month (status === 'sent', valid numeric message_id,
 * and no unresolved delivery error).
 */
export function isPayrollRecordConfirmedDelivered(
  record: Partial<PayrollRecord> | null | undefined,
  targetMonthId?: string
): boolean {
  if (!record) return false;
  if (targetMonthId && record.payrollMonth && record.payrollMonth !== targetMonthId) {
    return false;
  }
  if (record.messageStatus !== 'sent') {
    return false;
  }
  if (!isValidTelegramMessageId(record.telegramMessageId)) {
    return false;
  }
  if (record.messageError && String(record.messageError).trim().length > 0) {
    return false;
  }
  return true;
}

/**
 * Computes the accurate effective message status for a payroll record.
 * - Incomplete 'sent' records without a valid Telegram message_id are treated as 'failed' (if error exists) or 'not_sent'.
 * - Stale 'sending' records when no active delivery is in flight are treated as 'failed' (if error exists) or 'not_sent'.
 */
export function getEffectiveMessageStatus(
  record: Partial<PayrollRecord> | null | undefined,
  isActivelyDelivering = false
): MessageStatus {
  if (!record || !record.messageStatus) {
    return 'not_sent';
  }
  if (isActivelyDelivering || record.messageStatus === 'sending') {
    if (isActivelyDelivering) return 'sending';
    return record.messageError ? 'failed' : 'not_sent';
  }
  if (record.messageStatus === 'sent') {
    if (isPayrollRecordConfirmedDelivered(record)) {
      return 'sent';
    }
    return record.messageError ? 'failed' : 'not_sent';
  }
  if (record.messageStatus === 'failed') {
    return 'failed';
  }
  return 'not_sent';
}

export interface SendEligibilityResult {
  eligible: boolean;
  effectiveStatus: MessageStatus;
  skipReason?: string;
}

/**
 * Shared duplicate-prevention and retry eligibility check used consistently
 * for both single-row send and batch send (including dry-run).
 */
export function evaluateSendEligibility(
  record: PayrollRecord,
  options: {
    monthId: string;
    retryFailedOnly?: boolean;
    isActivelyDelivering?: boolean;
  }
): SendEligibilityResult {
  const effectiveStatus = getEffectiveMessageStatus(record, options.isActivelyDelivering);

  if (options.isActivelyDelivering) {
    return {
      eligible: false,
      effectiveStatus: 'sending',
      skipReason: 'Delivery currently in progress',
    };
  }

  if (isPayrollRecordConfirmedDelivered(record, options.monthId)) {
    return {
      eligible: false,
      effectiveStatus: 'sent',
      skipReason: 'Already Sent (Duplicate Prevented)',
    };
  }

  if (options.retryFailedOnly && effectiveStatus !== 'failed') {
    return {
      eligible: false,
      effectiveStatus,
      skipReason: 'Skipped (Retry Failed Only)',
    };
  }

  return {
    eligible: true,
    effectiveStatus,
  };
}

/**
 * Parses and validates a string Net Pay (USD) input.
 * Preserves empty string as invalid (never coerces empty to 0),
 * while allowing intentional '0' or '0.00' as valid 0.
 */
export function parseNetPayInput(raw: string): {
  valid: boolean;
  value: number | null;
  error?: string;
} {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      value: null,
      error: 'Please enter Net Pay (USD).',
    };
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return {
      valid: false,
      value: null,
      error: 'Please enter a valid non-negative Net Pay amount.',
    };
  }

  return {
    valid: true,
    value: Math.round(parsed * 100) / 100,
  };
}
