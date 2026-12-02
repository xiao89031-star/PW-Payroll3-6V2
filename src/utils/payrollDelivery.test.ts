import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidTelegramMessageId,
  isPayrollRecordConfirmedDelivered,
  getEffectiveMessageStatus,
  evaluateSendEligibility,
  parseNetPayInput,
} from './payrollDelivery';
import { PayrollRecord } from '../types';

function makeRecord(overrides: Partial<PayrollRecord> = {}): PayrollRecord {
  return {
    payrollRecordId: '2026-11_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2026-11',
    employeeName: 'Alice Chan',
    position: 'Staff',
    telegramChatId: '542109876',
    telegramBindingStatus: 'registered',
    netSalary: 1500,
    salaryFields: {},
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

test('isValidTelegramMessageId accepts positive finite integers only', () => {
  assert.strictEqual(isValidTelegramMessageId(101), true);
  assert.strictEqual(isValidTelegramMessageId(999999999), true);
  assert.strictEqual(isValidTelegramMessageId(0), false);
  assert.strictEqual(isValidTelegramMessageId(-5), false);
  assert.strictEqual(isValidTelegramMessageId(12.34), false);
  assert.strictEqual(isValidTelegramMessageId('101'), false);
  assert.strictEqual(isValidTelegramMessageId(undefined), false);
  assert.strictEqual(isValidTelegramMessageId(null), false);
});

test('isPayrollRecordConfirmedDelivered only confirms genuine sent records for target month', () => {
  assert.strictEqual(
    isPayrollRecordConfirmedDelivered(
      makeRecord({ messageStatus: 'sent', telegramMessageId: 456 }),
      '2026-11'
    ),
    true
  );

  // Incomplete 'sent' without message_id must NOT trigger duplicate prevention
  assert.strictEqual(
    isPayrollRecordConfirmedDelivered(
      makeRecord({ messageStatus: 'sent', telegramMessageId: undefined }),
      '2026-11'
    ),
    false
  );

  // 'sent' with unresolved error must NOT trigger duplicate prevention
  assert.strictEqual(
    isPayrollRecordConfirmedDelivered(
      makeRecord({ messageStatus: 'sent', telegramMessageId: 456, messageError: '400 Bad Request' }),
      '2026-11'
    ),
    false
  );

  // Different month must NOT trigger duplicate prevention
  assert.strictEqual(
    isPayrollRecordConfirmedDelivered(
      makeRecord({ payrollMonth: '2026-10', messageStatus: 'sent', telegramMessageId: 456 }),
      '2026-11'
    ),
    false
  );

  // not_sent, failed, sending must NEVER be considered confirmed delivered
  assert.strictEqual(isPayrollRecordConfirmedDelivered(makeRecord({ messageStatus: 'not_sent' }), '2026-11'), false);
  assert.strictEqual(isPayrollRecordConfirmedDelivered(makeRecord({ messageStatus: 'failed' }), '2026-11'), false);
  assert.strictEqual(isPayrollRecordConfirmedDelivered(makeRecord({ messageStatus: 'sending' }), '2026-11'), false);
});

test('getEffectiveMessageStatus normalizes incomplete and stale statuses accurately', () => {
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'not_sent' })), 'not_sent');
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'failed', messageError: 'Blocked' })), 'failed');
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'sent', telegramMessageId: 123 })), 'sent');

  // Incomplete 'sent' without telegramMessageId falls back to not_sent / failed
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'sent' })), 'not_sent');
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'sent', messageError: 'Timeout' })), 'failed');

  // Stale 'sending' when not actively delivering falls back to not_sent / failed
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'sending' }), false), 'not_sent');
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'sending', messageError: 'Err' }), false), 'failed');
  assert.strictEqual(getEffectiveMessageStatus(makeRecord({ messageStatus: 'sending' }), true), 'sending');
});

test('evaluateSendEligibility enforces strict duplicate prevention and accurate retryFailedOnly behavior', () => {
  const notSent = makeRecord({ messageStatus: 'not_sent' });
  const failed = makeRecord({ messageStatus: 'failed', messageError: 'Telegram timeout' });
  const staleSending = makeRecord({ messageStatus: 'sending' });
  const corruptSentNoId = makeRecord({ messageStatus: 'sent', telegramMessageId: undefined });
  const confirmedSent = makeRecord({ messageStatus: 'sent', telegramMessageId: 789 });

  // Normal send mode (retryFailedOnly = false)
  assert.deepStrictEqual(evaluateSendEligibility(notSent, { monthId: '2026-11' }), {
    eligible: true,
    effectiveStatus: 'not_sent',
  });
  assert.deepStrictEqual(evaluateSendEligibility(failed, { monthId: '2026-11' }), {
    eligible: true,
    effectiveStatus: 'failed',
  });
  assert.deepStrictEqual(evaluateSendEligibility(staleSending, { monthId: '2026-11' }), {
    eligible: true,
    effectiveStatus: 'not_sent',
  });
  assert.deepStrictEqual(evaluateSendEligibility(corruptSentNoId, { monthId: '2026-11' }), {
    eligible: true,
    effectiveStatus: 'not_sent',
  });
  assert.deepStrictEqual(evaluateSendEligibility(confirmedSent, { monthId: '2026-11' }), {
    eligible: false,
    effectiveStatus: 'sent',
    skipReason: 'Already Sent (Duplicate Prevented)',
  });

  // Retry failed only mode (retryFailedOnly = true)
  assert.strictEqual(
    evaluateSendEligibility(failed, { monthId: '2026-11', retryFailedOnly: true }).eligible,
    true
  );
  assert.strictEqual(
    evaluateSendEligibility(notSent, { monthId: '2026-11', retryFailedOnly: true }).eligible,
    false
  );
  assert.strictEqual(
    evaluateSendEligibility(confirmedSent, { monthId: '2026-11', retryFailedOnly: true }).skipReason,
    'Already Sent (Duplicate Prevented)'
  );
  assert.strictEqual(
    evaluateSendEligibility(notSent, { monthId: '2026-11', isActivelyDelivering: true }).skipReason,
    'Delivery currently in progress'
  );
});

test('parseNetPayInput validates empty input without defaulting to 0 while allowing intentional 0', () => {
  assert.strictEqual(parseNetPayInput('').valid, false);
  assert.strictEqual(parseNetPayInput('   ').valid, false);
  assert.strictEqual(parseNetPayInput('-10').valid, false);
  assert.strictEqual(parseNetPayInput('abc').valid, false);

  assert.deepStrictEqual(parseNetPayInput('0'), { valid: true, value: 0 });
  assert.deepStrictEqual(parseNetPayInput('0.00'), { valid: true, value: 0 });
  assert.deepStrictEqual(parseNetPayInput('1250.556'), { valid: true, value: 1250.56 });
});
