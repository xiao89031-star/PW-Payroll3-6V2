import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isTelegramStartCommand,
  buildWelcomeMessage,
  buildWelcomeMessageHtml,
  buildWelcomeInlineKeyboard,
  buildSalaryInlineKeyboard,
  buildSalaryDetailInlineKeyboard,
  CONFIRMED_SALARY_BUTTON_TEXT,
  buildCompactConfirmPromptText,
  buildConfirmSalarySuccessText,
  buildCompactConfirmPromptKeyboard,
  TELEGRAM_CONFIRM_MESSAGES,
  parseConfirmFinalPayload,
  parseTelegramCallbackData,
  buildSharedContactButton,
  cleanTelegramUsername,
  sanitizeTelegramLog,
  formatTelegramPayrollMonth,
  formatTelegramSalaryNotification,
  formatTelegramSalaryDetails,
} from './telegramHelpers';
import { PAYROLL_KEYS, calculatePayrollBreakdown } from './payrollCalculator';
import {
  processTelegramUpdate,
  TelegramUpdateDeps,
  isTransientNetworkError,
  computePollerBackoffMs,
  runTelegramPollerTick,
  ensureBotStartCommandRegistered,
  resetTelegramRuntimeMemoryForTests,
} from '../../server';
import { Employee, HrContactSettings, PayrollRecord } from '../types';

test('Test Case 1 & 2: Welcome message has proper line breaks and exact English content', () => {
  const testChatId = '542109876';
  const message = buildWelcomeMessage(testChatId);

  assert.ok(message.includes('\n'), 'Message must contain actual line breaks');
  assert.ok(!message.includes('\\n'), 'Message must not contain double-escaped \\n');
  assert.equal(/[\u1780-\u17FF]/.test(message), false, 'Welcome message must contain zero Khmer characters');

  const expectedText = `Welcome to Prime Way Payroll
Telegram ID: 542109876
Please send this ID to HR.`;

  assert.strictEqual(message.trim(), expectedText.trim(), 'Message content must match exact English specification');

  const htmlMessage = buildWelcomeMessageHtml(testChatId);
  assert.equal(/[\u1780-\u17FF]/.test(htmlMessage), false, 'HTML welcome message must contain zero Khmer characters');
  assert.ok(htmlMessage.includes('<code>542109876</code>'), 'HTML message should wrap Chat ID in <code> for tap-to-copy');
  assert.ok(htmlMessage.includes('<b>Welcome to Prime Way Payroll</b>'));
  assert.ok(htmlMessage.includes('Please send this ID to HR.'));
});

test('Test Case 3 & 4: English-only concise welcome message without Khmer or extra blank lines', () => {
  const message = buildWelcomeMessage('123456');

  assert.equal(/[\u1780-\u17FF]/.test(message), false, 'Must not contain any Khmer text');
  assert.ok(!message.includes('\n\n'), 'Must avoid unnecessary blank lines for mobile screens');

  const lines = message.split('\n').filter((l) => l.trim().length > 0);
  assert.strictEqual(lines.length, 3, 'Must have exactly 3 concise lines of text');
});

test('Test Case 5 & 6: Dynamic Chat ID substitution in English welcome message', () => {
  const customChatId = '987654321';
  const message = buildWelcomeMessage(customChatId);

  assert.ok(message.includes(`Telegram ID: ${customChatId}`));
  assert.ok(!message.includes('${chatId}'));
  assert.ok(message.includes('Welcome to Prime Way Payroll'));
  assert.ok(message.includes('Telegram ID: 987654321'));
  assert.ok(message.includes('Please send this ID to HR.'));
});

test('Shared HR Contact & Keyboard Builders: same config drives /start and salary notifications with English-only buttons', () => {
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    description: 'Contact HR for assistance.',
    isEnabled: true,
  };

  const welcomeKb = buildWelcomeInlineKeyboard('542109876', hrContact);
  assert.strictEqual(welcomeKb.inline_keyboard.length, 2, 'Welcome keyboard must have 2 vertical rows');
  assert.deepStrictEqual(welcomeKb.inline_keyboard[0], [
    { text: 'Copy ID', copy_text: { text: '542109876' } },
  ]);
  assert.deepStrictEqual(welcomeKb.inline_keyboard[1], [
    { text: 'Call Me', url: 'https://t.me/him_sreyneang' },
  ]);

  // Configured displayName applies verbatim (no silent hardcoded override)
  const customKhmerContact: HrContactSettings = {
    displayName: 'ទាក់ទង HR',
    telegramUsername: '@him_sreyneang',
    isEnabled: true,
  };
  assert.deepStrictEqual(buildSharedContactButton(customKhmerContact), {
    text: 'ទាក់ទង HR',
    url: 'https://t.me/him_sreyneang',
  });

  const salaryKb = buildSalaryInlineKeyboard('2026-11_EMP001', hrContact, false);
  assert.strictEqual(salaryKb.inline_keyboard.length, 2, 'Salary keyboard must have 2 rows');
  assert.deepStrictEqual(salaryKb.inline_keyboard[0], [
    { text: 'Details', callback_data: 'detail:2026-11_EMP001' },
    { text: 'Confirm', callback_data: 'confirm:2026-11_EMP001' },
  ]);
  assert.deepStrictEqual(
    salaryKb.inline_keyboard[1][0],
    { text: 'Call Me', url: 'https://t.me/him_sreyneang' },
    'Salary contact button must use shared HR Contact label & Telegram URL'
  );

  // Updating displayName & username updates welcome, salary summary, and salary details identically
  const updatedContact: HrContactSettings = {
    displayName: 'HR Support',
    telegramUsername: 'new_hr_admin',
    isEnabled: true,
  };
  assert.deepStrictEqual(
    buildWelcomeInlineKeyboard('542109876', updatedContact).inline_keyboard[1][0],
    { text: 'HR Support', url: 'https://t.me/new_hr_admin' }
  );
  assert.deepStrictEqual(
    buildSalaryInlineKeyboard('2026-11_EMP001', updatedContact).inline_keyboard[1][0],
    { text: 'HR Support', url: 'https://t.me/new_hr_admin' }
  );
  assert.deepStrictEqual(
    buildSalaryDetailInlineKeyboard('2026-11_EMP001', updatedContact).inline_keyboard[1][0],
    { text: 'HR Support', url: 'https://t.me/new_hr_admin' }
  );

  // Disabled or invalid username hides contact button on both
  const disabledContact: HrContactSettings = { ...hrContact, isEnabled: false };
  assert.strictEqual(buildSharedContactButton(disabledContact), null);
  assert.strictEqual(buildWelcomeInlineKeyboard('542109876', disabledContact).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryInlineKeyboard('2026-11_EMP001', disabledContact).inline_keyboard.length, 1);

  const missingUsername: HrContactSettings = { displayName: 'Call Me', telegramUsername: '', isEnabled: true };
  assert.strictEqual(buildSharedContactButton(missingUsername), null);
  assert.strictEqual(buildWelcomeInlineKeyboard('542109876', missingUsername).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryInlineKeyboard('2026-11_EMP001', missingUsername).inline_keyboard.length, 1);
});

test('cleanTelegramUsername normalizes valid handles and rejects invalid values', () => {
  assert.strictEqual(cleanTelegramUsername('@him_sreyneang'), 'him_sreyneang');
  assert.strictEqual(cleanTelegramUsername('him_sreyneang'), 'him_sreyneang');
  assert.strictEqual(cleanTelegramUsername('https://t.me/him_sreyneang?start=1'), 'him_sreyneang');
  assert.strictEqual(cleanTelegramUsername(''), '');
  assert.strictEqual(cleanTelegramUsername('   '), '');
  assert.strictEqual(cleanTelegramUsername('ab'), '');
  assert.strictEqual(cleanTelegramUsername('bad username'), '');
});

test('processTelegramUpdate /start: concurrent & sequential duplicate update_id sends exactly ONE welcome message', async () => {
  const claimed = new Set<string>();
  const sentCalls: Array<{ chatId: string; text: string; replyMarkup: any; parseMode: any }> = [];
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    isEnabled: true,
  };

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    sendMessage: async (_token, chatId, text, replyMarkup, parseMode) => {
      await new Promise((r) => setTimeout(r, 15));
      sentCalls.push({ chatId, text, replyMarkup, parseMode });
      return { ok: true, result: { message_id: 101 } };
    },
  };

  const updateId = 900001001;
  const startUpdate = {
    update_id: updateId,
    message: {
      message_id: 1,
      chat: { id: 542109876, type: 'private' },
      text: '/start',
    },
  };

  // Simulate concurrent webhook + polling race with same update_id
  const [res1, res2] = await Promise.all([
    processTelegramUpdate(startUpdate, 'dummy-token', deps),
    processTelegramUpdate(startUpdate, 'dummy-token', deps),
  ]);

  assert.strictEqual(res1, true);
  assert.strictEqual(res2, false);
  assert.strictEqual(sentCalls.length, 1, 'Concurrent duplicate update_id must send exactly ONE welcome message');

  // Sequential replay of same update_id
  const res3 = await processTelegramUpdate(startUpdate, 'dummy-token', deps);
  assert.strictEqual(res3, false);
  assert.strictEqual(sentCalls.length, 1, 'Sequential duplicate update_id must NOT resend');

  // Verify exact message format and vertical 2 buttons
  assert.strictEqual(sentCalls[0].chatId, '542109876');
  assert.strictEqual(sentCalls[0].parseMode, 'HTML');
  assert.ok(sentCalls[0].text.includes('<code>542109876</code>'));
  assert.deepStrictEqual(sentCalls[0].replyMarkup.inline_keyboard, [
    [{ text: 'Copy ID', copy_text: { text: '542109876' } }],
    [{ text: 'Call Me', url: 'https://t.me/him_sreyneang' }],
  ]);

  // Distinct update_id for a second /start triggers a new welcome message
  const secondStartUpdate = {
    update_id: 900001002,
    message: {
      message_id: 2,
      chat: { id: 542109876, type: 'private' },
      text: '/start',
    },
  };
  const res4 = await processTelegramUpdate(secondStartUpdate, 'dummy-token', deps);
  assert.strictEqual(res4, true);
  assert.strictEqual(sentCalls.length, 2, 'New /start with distinct update_id must send one new welcome message');
});

test('processTelegramUpdate /start: atomic pre-send claim prevents duplicate retries while a new manual /start succeeds after failure', async () => {
  resetTelegramRuntimeMemoryForTests();
  const claimed = new Set<string>();
  const callOrder: string[] = [];
  let attempt = 0;

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => null,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      callOrder.push(`claim:${k}`);
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    sendMessage: async () => {
      attempt++;
      callOrder.push(`send:${attempt}`);
      if (attempt === 1) {
        return { ok: false, error_code: 502, description: 'Temporary Telegram gateway timeout' };
      }
      return { ok: true, result: { message_id: 202 } };
    },
  };

  const firstUpdate = {
    update_id: 900002001,
    message: {
      message_id: 10,
      chat: { id: 777888999, type: 'private' },
      text: '/start',
    },
  };

  const firstAttempt = await processTelegramUpdate(firstUpdate, 'dummy-token', deps);
  assert.strictEqual(firstAttempt, false, 'Failed sendMessage must return false');
  assert.strictEqual(
    claimed.has('900002001'),
    true,
    'update_id must be atomically claimed BEFORE sendMessage so duplicate retries of the same update_id never send 2 welcomes'
  );
  assert.deepStrictEqual(callOrder, ['claim:900002001', 'send:1']);

  // Duplicate retry of the exact same update_id is blocked
  const dupRetry = await processTelegramUpdate(firstUpdate, 'dummy-token', deps);
  assert.strictEqual(dupRetry, false);
  assert.strictEqual(attempt, 1);

  // New manual /start (distinct update_id) succeeds cleanly
  const manualRetryUpdate = {
    update_id: 900002002,
    message: {
      message_id: 11,
      chat: { id: 777888999, type: 'private' },
      text: '/start',
    },
  };
  const retryAttempt = await processTelegramUpdate(manualRetryUpdate, 'dummy-token', deps);
  assert.strictEqual(retryAttempt, true, 'New manual /start with fresh update_id must succeed');
  assert.strictEqual(claimed.has('900002002'), true);
  assert.strictEqual(attempt, 2);
});

test('processTelegramUpdate legacy copy_id & copy_code callbacks: never send extra Chat ID message and instruct user to /start', async () => {
  const claimed = new Set<string>();
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const sentMessages: Array<{ chatId: string; text: string; parseMode: any }> = [];

  const deps: TelegramUpdateDeps = {
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    answerCallback: async (_token, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_token, chatId, text, _markup, parseMode) => {
      sentMessages.push({ chatId, text, parseMode });
      return { ok: true, result: { message_id: 303 } };
    },
  };

  const copyUpdate = {
    update_id: 900003001,
    callback_query: {
      id: 'cb_12345',
      from: { id: 542109876, username: 'employee_user' },
      data: 'copy_id:542109876',
    },
  };

  const handled = await processTelegramUpdate(copyUpdate, 'dummy-token', deps);
  assert.strictEqual(handled, true);
  assert.strictEqual(sentMessages.length, 0, 'Must NEVER send a separate Chat ID message');
  assert.strictEqual(callbackAnswers.length, 1);
  assert.strictEqual(callbackAnswers[0].showAlert, true);
  assert.ok(callbackAnswers[0].text?.includes('/start'));
  assert.ok(!callbackAnswers[0].text?.toLowerCase().includes('copied to clipboard'));
  assert.strictEqual(claimed.has('900003001'), true);

  const legacyUpdate = {
    update_id: 900003002,
    callback_query: {
      id: 'cb_legacy',
      from: { id: 888999000 },
      message: { chat: { id: 888999000 } },
      data: 'copy_code:888999000',
    },
  };

  const legacyHandled = await processTelegramUpdate(legacyUpdate, 'dummy-token', deps);
  assert.strictEqual(legacyHandled, true);
  assert.strictEqual(sentMessages.length, 0, 'Legacy copy_code must also NEVER send extra messages');
  assert.strictEqual(callbackAnswers.length, 2);
  assert.strictEqual(claimed.has('900003002'), true);
});

test('Compact Salary Confirmation UX: prompt, Cancel, Final Confirm (summary & detail), and duplicate protection', async () => {
  const claimed = new Set<string>();
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    isEnabled: true,
  };

  const store = new Map<string, PayrollRecord>();
  const confirmationRecords = new Map<string, any>();

  const baseRecord: PayrollRecord = {
    id: '2026-11_EMP001',
    payrollRecordId: '2026-11_EMP001',
    employeeId: 'EMP001',
    payrollMonth: '2026-11',
    employeeName: 'Sokha Meng',
    position: 'Engineer',
    telegramChatId: '542109876',
    netSalary: 1850.5,
    salaryFields: {},
    messageStatus: 'sent',
    telegramMessageId: 500,
    confirmationStatus: 'pending',
    createdDate: '2026-11-10T00:00:00.000Z',
    updatedDate: '2026-11-10T00:00:00.000Z',
  };
  store.set(baseRecord.payrollRecordId, { ...baseRecord });

  let seqLock = Promise.resolve();
  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const editedMarkups: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const deletedMessages: Array<{ chatId: string; messageId: number }> = [];

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => {
      const r = store.get(id);
      return r ? { ...r } : null;
    },
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      let outcome!: any;
      seqLock = seqLock.then(async () => {
        const rec = store.get(recordId);
        if (!rec) {
          outcome = { status: 'not_found' };
          return;
        }
        if (rec.telegramChatId !== chatId) {
          outcome = { status: 'unauthorized' };
          return;
        }
        if (rec.confirmationStatus === 'confirmed') {
          outcome = { status: 'already_confirmed', record: { ...rec } };
          return;
        }
        const now = '2026-11-13T10:00:00.000Z';
        const updated: PayrollRecord = {
          ...rec,
          confirmationStatus: 'confirmed',
          confirmedAt: now,
          confirmedByChatId: chatId,
          updatedDate: now,
        };
        store.set(recordId, updated);
        confirmationRecords.set(`conf_${recordId}`, {
          confirmationId: `conf_${recordId}`,
          payrollRecordId: recordId,
          confirmedAt: now,
        });
        outcome = { status: 'confirmed', record: updated };
      });
      await seqLock;
      return outcome;
    },
    answerCallback: async (_token, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_token, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 700 + sentMessages.length } };
    },
    editMessageReplyMarkup: async (_token, chatId, messageId, replyMarkup) => {
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true };
    },
    deleteMessage: async (_token, chatId, messageId) => {
      deletedMessages.push({ chatId, messageId });
      return { ok: true };
    },
  };

  // 1. Clicking "✅ Confirm" on Salary Information message sends ONLY the short prompt with [Confirm, Cancel]
  const firstClickRes = await processTelegramUpdate(
    {
      update_id: 900004001,
      callback_query: {
        id: 'cb_c1',
        from: { id: 542109876 },
        message: {
          message_id: 500,
          chat: { id: 542109876 },
          reply_markup: buildSalaryInlineKeyboard('2026-11_EMP001', hrContact, false),
        },
        data: 'confirm:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(firstClickRes, true);
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmationStatus, 'pending', 'First click must NOT confirm yet');
  assert.strictEqual(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes('<b>Confirm Salary</b>'));
  assert.ok(sentMessages[0].text.includes('Are you sure you want to confirm your salary for 11-2026?'));
  assert.ok(!sentMessages[0].text.includes('November 2026'));
  assert.ok(sentMessages[0].text.includes('Net Salary: $1,850.50'));
  assert.ok(!sentMessages[0].text.includes('$1,850.50 USD'));
  assert.equal(/[\u1780-\u17FF]/.test(sentMessages[0].text), false);
  assert.ok(sentMessages[0].text.includes('Please confirm only after reviewing your salary details.'));
  assert.ok(!sentMessages[0].text.includes('Hello Sokha'), 'Must not render the old verbose confirmation page');
  assert.deepStrictEqual(sentMessages[0].replyMarkup.inline_keyboard, [
    [
      { text: 'Close', callback_data: 'cc:2026-11_EMP001' },
      { text: 'Confirm', callback_data: 'cf:1:500:2026-11_EMP001' },
    ],
  ]);

  // 2. Clicking "Cancel" deletes the temporary prompt, leaves salary pending, leaves original message untouched
  const cancelRes = await processTelegramUpdate(
    {
      update_id: 900004002,
      callback_query: {
        id: 'cb_cancel',
        from: { id: 542109876 },
        message: {
          message_id: 701,
          chat: { id: 542109876 },
        },
        data: 'cc:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(cancelRes, true);
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmationStatus, 'pending', 'Cancel must keep salary pending');
  assert.strictEqual(deletedMessages.length, 1);
  assert.deepStrictEqual(deletedMessages[0], { chatId: '542109876', messageId: 701 });
  assert.strictEqual(editedMarkups.length, 0, 'Cancel must not modify original salary message');
  assert.strictEqual(sentMessages.length, 1, 'Cancel must not send any extra message');

  // 3. Re-click Confirm -> click final Confirm (and simulate concurrent duplicate final click!)
  await processTelegramUpdate(
    {
      update_id: 900004003,
      callback_query: {
        id: 'cb_c2',
        from: { id: 542109876 },
        message: {
          message_id: 500,
          chat: { id: 542109876 },
          reply_markup: buildSalaryInlineKeyboard('2026-11_EMP001', hrContact, false),
        },
        data: 'confirm:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sentMessages.length, 2);

  const [finalRes1, finalRes2] = await Promise.all([
    processTelegramUpdate(
      {
        update_id: 900004004,
        callback_query: {
          id: 'cb_final_1',
          from: { id: 542109876 },
          message: { message_id: 702, chat: { id: 542109876 } },
          data: 'cf:1:500:2026-11_EMP001',
        },
      },
      'dummy-token',
      deps
    ),
    processTelegramUpdate(
      {
        update_id: 900004005,
        callback_query: {
          id: 'cb_final_2',
          from: { id: 542109876 },
          message: { message_id: 702, chat: { id: 542109876 } },
          data: 'cf:1:500:2026-11_EMP001',
        },
      },
      'dummy-token',
      deps
    ),
  ]);

  assert.strictEqual(finalRes1, true);
  assert.strictEqual(finalRes2, true);
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmationStatus, 'confirmed');
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmedAt, '2026-11-13T10:00:00.000Z');
  assert.strictEqual(confirmationRecords.size, 1, 'Must create exactly ONE confirmation record');
  assert.strictEqual(sentMessages.length, 2, 'Must NOT send any additional confirmation success message');
  assert.strictEqual(deletedMessages.length, 2, 'Must remove temporary prompt message 702');
  assert.deepStrictEqual(deletedMessages[1], { chatId: '542109876', messageId: 702 });

  // Original message 500 updated in-place to [Details, ☑️ Confirmed Salary] + [Call Me]
  assert.strictEqual(editedMarkups.length, 1);
  assert.strictEqual(editedMarkups[0].messageId, 500);
  assert.deepStrictEqual(editedMarkups[0].replyMarkup.inline_keyboard, [
    [
      { text: 'Details', callback_data: 'detail:2026-11_EMP001' },
      { text: CONFIRMED_SALARY_BUTTON_TEXT, callback_data: 'confirmed_done:2026-11_EMP001' },
    ],
    [{ text: 'Call Me', url: 'https://t.me/him_sreyneang' }],
  ]);

  // Duplicate callback received English alert-only response
  const dupAlert = callbackAnswers.find((c) => c.id === 'cb_final_2');
  assert.deepStrictEqual(dupAlert, {
    id: 'cb_final_2',
    text: 'This salary has already been confirmed.',
    showAlert: true,
  });

  // 4. Clicking Confirm or ☑️ Confirmed Salary again shows English alert ONLY, zero new messages, zero edits
  await processTelegramUpdate(
    {
      update_id: 900004006,
      callback_query: {
        id: 'cb_already_1',
        from: { id: 542109876 },
        message: { message_id: 500, chat: { id: 542109876 } },
        data: 'confirm:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );
  await processTelegramUpdate(
    {
      update_id: 900004007,
      callback_query: {
        id: 'cb_already_2',
        from: { id: 542109876 },
        message: { message_id: 500, chat: { id: 542109876 } },
        data: 'confirmed_done:2026-11_EMP001',
      },
    },
    'dummy-token',
    deps
  );

  assert.deepStrictEqual(callbackAnswers.find((c) => c.id === 'cb_already_1'), {
    id: 'cb_already_1',
    text: 'This salary has already been confirmed.',
    showAlert: true,
  });
  assert.deepStrictEqual(callbackAnswers.find((c) => c.id === 'cb_already_2'), {
    id: 'cb_already_2',
    text: 'This salary has already been confirmed.',
    showAlert: true,
  });
  assert.strictEqual(sentMessages.length, 2, 'Already-confirmed clicks must NOT send any new message');
  assert.strictEqual(editedMarkups.length, 1, 'Already-confirmed clicks must NOT edit original message');
  assert.strictEqual(store.get('2026-11_EMP001')?.confirmedAt, '2026-11-13T10:00:00.000Z');
});

test('Confirming from SALARY DETAILS STATEMENT preserves detail-only keyboard layout & blocks unauthorized Chat IDs', async () => {
  const claimed = new Set<string>();
  const hrContact: HrContactSettings = {
    displayName: 'Call Me',
    telegramUsername: '@him_sreyneang',
    isEnabled: true,
  };
  const record: PayrollRecord = {
    id: '2026-11_EMP002',
    payrollRecordId: '2026-11_EMP002',
    employeeId: 'EMP002',
    payrollMonth: '2026-11',
    employeeName: 'Dara Chan',
    position: 'HR',
    telegramChatId: '654321987',
    netSalary: 1400,
    salaryFields: {},
    messageStatus: 'sent',
    telegramMessageId: 600,
    confirmationStatus: 'pending',
    createdDate: '2026-11-10T00:00:00.000Z',
    updatedDate: '2026-11-10T00:00:00.000Z',
  };

  const editedMarkups: any[] = [];
  const callbackAnswers: any[] = [];
  const sentMessages: any[] = [];

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      if (record.telegramChatId !== chatId) return { status: 'unauthorized' };
      record.confirmationStatus = 'confirmed';
      record.confirmedAt = '2026-11-13T10:05:00.000Z';
      return { status: 'confirmed', record };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 801 } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true };
    },
    deleteMessage: async () => ({ ok: true }),
  };

  // Unauthorized Chat ID cannot confirm or cancel another employee's record
  await processTelegramUpdate(
    {
      update_id: 900005001,
      callback_query: {
        id: 'cb_unauth',
        from: { id: 999999999 },
        message: { message_id: 600, chat: { id: 999999999 } },
        data: 'cf:0:600:2026-11_EMP002',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'pending');
  assert.strictEqual(callbackAnswers[0].showAlert, true);
  assert.ok(callbackAnswers[0].text.includes('Security Verification Failed'));

  // Authorized employee clicks Confirm on SALARY DETAILS STATEMENT (message 600, no detail button)
  await processTelegramUpdate(
    {
      update_id: 900005002,
      callback_query: {
        id: 'cb_det_prompt',
        from: { id: 654321987 },
        message: {
          message_id: 600,
          chat: { id: 654321987 },
          reply_markup: buildSalaryDetailInlineKeyboard('2026-11_EMP002', hrContact, false),
        },
        data: 'confirm:2026-11_EMP002',
      },
    },
    'dummy-token',
    deps
  );

  // Prompt should encode hasDetailBtn = 0 with Close LEFT and Confirm RIGHT
  assert.ok(sentMessages[1].text.includes('<b>Confirm Salary</b>'));
  assert.ok(sentMessages[1].text.includes('Are you sure you want to confirm your salary for 11-2026?'));
  assert.ok(sentMessages[1].text.includes('Net Salary: $1,400.00'));
  assert.ok(sentMessages[1].text.includes('Please confirm only after reviewing your salary details.'));
  assert.equal(/[\u1780-\u17FF]/.test(sentMessages[1].text), false);
  assert.deepStrictEqual(sentMessages[1].replyMarkup.inline_keyboard, [
    [
      { text: 'Close', callback_data: 'cc:2026-11_EMP002' },
      { text: 'Confirm', callback_data: 'cf:0:600:2026-11_EMP002' },
    ],
  ]);

  // Final confirm from detail prompt
  await processTelegramUpdate(
    {
      update_id: 900005003,
      callback_query: {
        id: 'cb_det_final',
        from: { id: 654321987 },
        message: { message_id: 801, chat: { id: 654321987 } },
        data: 'cf:0:600:2026-11_EMP002',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(record.confirmationStatus, 'confirmed');
  assert.strictEqual(editedMarkups.length, 1);
  assert.deepStrictEqual(editedMarkups[0].replyMarkup.inline_keyboard, [
    [{ text: CONFIRMED_SALARY_BUTTON_TEXT, callback_data: 'confirmed_done:2026-11_EMP002' }],
    [{ text: 'Call Me', url: 'https://t.me/him_sreyneang' }],
  ]);
});

test('parseConfirmFinalPayload & compact keyboard respect 64-byte Telegram callback_data limit', () => {
  assert.deepStrictEqual(parseConfirmFinalPayload('1:500:2026-11_EMP001'), {
    recordId: '2026-11_EMP001',
    origMsgId: 500,
    hasDetailBtn: true,
  });
  assert.deepStrictEqual(parseConfirmFinalPayload('0:600:2026-11_EMP002'), {
    recordId: '2026-11_EMP002',
    origMsgId: 600,
    hasDetailBtn: false,
  });
  assert.deepStrictEqual(parseConfirmFinalPayload('2026-11_EMP001'), {
    recordId: '2026-11_EMP001',
    origMsgId: undefined,
    hasDetailBtn: true,
  });

  const kb = buildCompactConfirmPromptKeyboard('2026-11_EMP001', 500, true);
  assert.ok(new TextEncoder().encode(kb.inline_keyboard[0][0].callback_data).length <= 64);
  assert.ok(new TextEncoder().encode(kb.inline_keyboard[0][1].callback_data).length <= 64);
});

test('sanitizeTelegramLog redacts bot tokens and bearer authorization headers', () => {
  const raw = 'Error calling https://api.telegram.org/bot123456789:AAHxyz_SecretToken12345678/sendMessage with Bearer eyJhbGciOiJSUzI1NiJ9.payload.sig';
  const safe = sanitizeTelegramLog(raw);
  assert.ok(!safe.includes('123456789:AAHxyz_SecretToken12345678'));
  assert.ok(!safe.includes('eyJhbGciOiJSUzI1NiJ9'));
  assert.ok(safe.includes('bot[REDACTED]'));
  assert.ok(safe.includes('Bearer [REDACTED]'));
});

test('Telegram poller backoff and transient fetch-failure handling prevent warning spam and preserve offset safety', async () => {
  assert.equal(isTransientNetworkError(new TypeError('fetch failed')), true);
  assert.equal(isTransientNetworkError({ name: 'TimeoutError', message: 'The operation was aborted due to timeout' }), true);
  assert.equal(isTransientNetworkError(new Error('401 Unauthorized')), false);

  assert.equal(computePollerBackoffMs(0), 0);
  assert.equal(computePollerBackoffMs(1), 5000);
  assert.equal(computePollerBackoffMs(2), 10000);
  assert.equal(computePollerBackoffMs(3), 20000);
  assert.equal(computePollerBackoffMs(10), 60000);

  // When getWebhookInfo hits a network error, getUpdates must NOT be called in the same tick
  let getUpdatesCalled = false;
  const webhookNetRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: true }),
    fetchUpdates: async () => {
      getUpdatesCalled = true;
      return { ok: true, result: [] };
    },
  });
  assert.equal(webhookNetRes.status, 'transient_error');
  assert.equal(getUpdatesCalled, false);

  // When getUpdates throws TypeError('fetch failed'), returns transient_error cleanly
  const fetchErrRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(fetchErrRes.status, 'transient_error');

  // When an update fails delivery, lastUpdateId does NOT advance; when it succeeds, offset advances
  let offset = 100;
  const failUpdateRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({ ok: true, result: [{ update_id: 101 }] }),
    handleUpdate: async () => false,
    isClaimedInMemory: () => false,
    isProcessedInFirestore: async () => false,
    getLastUpdateId: () => offset,
    setLastUpdateId: (id) => {
      offset = id;
    },
  });
  assert.equal(failUpdateRes.status, 'ok');
  assert.equal(offset, 100);

  const okUpdateRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({ ok: true, result: [{ update_id: 101 }] }),
    handleUpdate: async () => true,
    isClaimedInMemory: () => true,
    isProcessedInFirestore: async () => true,
    getLastUpdateId: () => offset,
    setLastUpdateId: (id) => {
      offset = id;
    },
  });
  assert.equal(okUpdateRes.status, 'ok');
  assert.equal(offset, 101);

  // When getUpdates returns HTTP 409 due to an active webhook, skip cleanly
  const webhookConflictRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({
      ok: false,
      status: 409,
      description: "Conflict: can't use getUpdates method while webhook is active",
    }),
  });
  assert.equal(webhookConflictRes.status, 'skipped');

  // When getUpdates returns HTTP 409 due to another poller instance, back off as transient_error
  const pollerConflictRes = await runTelegramPollerTick({
    getLastWebhookReceivedTime: () => 0,
    resolveToken: async () => '123:abc',
    checkWebhookStatus: async () => ({ active: false, networkError: false }),
    fetchUpdates: async () => ({
      ok: false,
      status: 409,
      description: 'Conflict: terminated by other getUpdates request',
    }),
  });
  assert.equal(pollerConflictRes.status, 'transient_error');
});

test('Telegram confirmation prompt & salary details use clean $ currency format without USD suffix and sync structured overtime + dynamic optional allowances', () => {
  const promptText = buildCompactConfirmPromptText({ payrollMonth: '2026-11', netSalary: 1234.5 });
  assert.ok(promptText.includes('$1,234.50'));
  assert.ok(!promptText.includes('USD'));

  const record: PayrollRecord = {
    payrollRecordId: '2026-11_EMP777',
    employeeId: 'EMP777',
    payrollMonth: '2026-11',
    employeeName: 'Vannak Dara',
    position: 'Operations',
    telegramChatId: '542109876',
    netSalary: 1095,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 1000,
      'Performance Bonus': 60, // Imported Excel alias column title
      [PAYROLL_KEYS.HOLIDAY_PAY]: null, // Empty -> hidden
      [PAYROLL_KEYS.OTHER_ALLOWANCES]: '', // Empty -> hidden
    },
    overtimeRecords: [
      {
        id: 'ot_1',
        type: 'Regular Overtime / ថែមម៉ោងធម្មតា',
        unit: 'hour',
        quantity: 5,
        rate: 3,
        total: 15,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      {
        id: 'ot_2',
        type: 'Weekend Support',
        unit: 'day',
        quantity: 1,
        rate: 20,
        total: 20,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ],
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  };

  const msg = formatTelegramSalaryDetails(record);
  assert.equal(/[\u1780-\u17FF]/.test(msg), false, 'Telegram salary details must contain zero Khmer text');
  assert.ok(!msg.includes('USD'), 'Telegram salary details must not append USD suffix after $');
  assert.ok(!msg.includes('5 Hours × $3.00 = $15.00'), 'Must hide individual overtime calculations');
  assert.ok(!msg.includes('1 Day × $20.00 = $20.00'), 'Must hide individual overtime calculations');
  assert.ok(!msg.includes('Weekend Support'), 'Must hide individual overtime item names');
  assert.ok(!msg.includes('Regular Overtime'), 'Must hide individual overtime item names');
  assert.ok(msg.includes('Overtime: $35.00'));
  assert.ok(!msg.includes('Performance Bonus'), 'Must hide individual allowance items in Telegram');
  assert.ok(!msg.includes('Holiday Pay'));
  assert.ok(!msg.includes('Other Allowances'));
  assert.ok(msg.includes('Earned Basic Salary: $1,000.00'));
  assert.ok(msg.includes('Allowances: $60.00'));
  assert.ok(msg.includes('<b>Total Earnings: $1,095.00</b>'));
  assert.ok(msg.includes('Total Earnings: $1,095.00'));
  assert.ok(msg.includes('<b>Net Salary: $1,095.00</b>'));
});

test('Telegram Salary Notification & Detail Scenarios 1-9: complete, no OT, day+hour OT, custom items, empty deductions, zero attendance, no HR contact, confirmed', async () => {
  const hrContact: HrContactSettings = {
    displayName: 'HR Support',
    telegramUsername: '@primeway_hr',
    isEnabled: true,
  };

  // Scenario 1: Complete salary info (main notification + detailed breakdown A-D + 3 Khmer buttons)
  const fullCalc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 800,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 50,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
      [PAYROLL_KEYS.SALARY_TAX]: 24,
    },
    {
      overtimeRecords: [
        { id: 'ot_d', type: 'Holiday OT', unit: 'day', quantity: 2, rate: 30, total: 60, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
        { id: 'ot_h', type: 'Night OT', unit: 'hour', quantity: 4, rate: 5, total: 20, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
      ],
      customAllowances: [
        { id: 'ca_1', label: 'ប្រាក់ឧបត្ថម្ភអាហារ', amount: 35, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
      ],
      customDeductions: [
        { id: 'cd_1', label: 'Uniform Fee', amount: 10, createdAt: '2026-11-01', updatedAt: '2026-11-01' },
      ],
      forceCalculateTotals: true,
    }
  );

  const emp1: Employee = {
    employeeId: 'EMP101',
    employeeName: 'Sophea Chan',
    position: 'Accountant',
    department: 'Finance',
    abaAccount: '001234567',
    abaAccountName: 'CHAN SOPHEA',
    telegramUsername: '@sophea_chan',
    telegramChatId: '111222333',
    status: 'active',
    createdDate: '2026-01-01',
    updatedDate: '2026-11-01',
  };

  const rec1: PayrollRecord = {
    payrollRecordId: '2026-11_EMP101',
    employeeId: 'EMP101',
    payrollMonth: '2026-11',
    employeeName: 'Sophea Chan',
    position: 'Accountant',
    telegramChatId: '111222333',
    netSalary: fullCalc.netSalary,
    salaryFields: fullCalc.salaryFields,
    overtimeRecords: fullCalc.overtimeRecords,
    customAllowances: fullCalc.customAllowances,
    customDeductions: fullCalc.customDeductions,
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };

  const mainNotif = formatTelegramSalaryNotification(rec1, { employee: emp1 });
  assert.equal(/[\u1780-\u17FF]/.test(mainNotif), false);
  assert.ok(mainNotif.includes('Hello <b>Sophea Chan</b>!'));
  assert.ok(mainNotif.includes('• Payroll Month: 11-2026'));
  assert.ok(!mainNotif.includes('November 2026'));
  assert.ok(mainNotif.includes('<code>EMP101</code>'));
  assert.ok(mainNotif.includes('Accountant'));
  assert.ok(mainNotif.includes('$925.00'));
  assert.ok(!mainNotif.includes('USD'));
  assert.ok(
    mainNotif.includes('Please review your salary and tap "Confirm" if everything is correct.'),
    'Main notification must display clear English instruction'
  );
  assert.ok(!mainNotif.includes('Basic Salary:'), 'Main notification must NOT include full breakdown');
  assert.ok(!mainNotif.includes('001234567'), 'Main notification must stay short without ABA details');

  const kb1 = buildSalaryInlineKeyboard(rec1.payrollRecordId, hrContact, false);
  assert.deepStrictEqual(kb1.inline_keyboard, [
    [
      { text: 'Details', callback_data: 'detail:2026-11_EMP101' },
      { text: 'Confirm', callback_data: 'confirm:2026-11_EMP101' },
    ],
    [{ text: 'HR Support', url: 'https://t.me/primeway_hr' }],
  ]);

  const detail1 = formatTelegramSalaryDetails(rec1, 'November 2026', { employee: emp1 });
  assert.equal(/[\u1780-\u17FF]/.test(detail1), false);
  // Section A
  assert.ok(detail1.includes('<b>A. Employee Information</b>'));
  assert.ok(detail1.includes('• Payroll Month: 11-2026'));
  assert.ok(!detail1.includes('November 2026'));
  assert.ok(detail1.includes('ABA Account: <code>******4567</code>'));
  assert.ok(!detail1.includes('001234567'), 'Full ABA account must be masked in Telegram');
  assert.ok(detail1.includes('ABA Account Name: CHAN SOPHEA'));
  // Section B (Scenario 3: day + hour OT summed, no OT days/hours/rates/line items, no Daily Wage)
  assert.ok(detail1.includes('<b>B. Earnings</b>'));
  assert.ok(detail1.includes('Basic Salary: $800.00'));
  assert.ok(detail1.includes('Attendance: 26 / 26 days'));
  assert.ok(detail1.includes('Earned Basic Salary: $800.00'));
  assert.ok(detail1.includes('Overtime: $80.00'));
  assert.ok(!detail1.includes('Holiday OT'));
  assert.ok(!detail1.includes('Night OT'));
  assert.ok(!detail1.includes('$30.77')); // Hidden daily wage (800/26)
  assert.ok(!detail1.includes('$30.00')); // Hidden OT day rate
  assert.ok(!detail1.includes('$5.00')); // Hidden OT hour rate
  // Scenario 4 & 5: Allowances display total ONLY; Deductions display all itemized entries
  assert.ok(!detail1.includes('ប្រាក់ឧបត្ថម្ភអាហារ'));
  assert.ok(detail1.includes('Allowances: $85.00'));
  assert.ok(detail1.includes('<b>Total Earnings: $965.00</b>'));
  assert.ok(detail1.includes('<b>C. Deductions</b>'));
  assert.ok(detail1.includes('Uniform Fee: $10.00'));
  assert.ok(detail1.includes('<b>Total Deductions: $40.00</b>'));
  // Section D
  assert.ok(detail1.includes('<b>D. Salary Summary</b>'));
  assert.ok(detail1.includes('Total Earnings: $965.00'));
  assert.ok(detail1.includes('Total Deductions: -$40.00'));
  assert.ok(detail1.includes('<b>Net Salary: $925.00</b>'));

  // Scenario 2 & 6: No overtime & empty optional deduction fields
  const noOtNoDedCalc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 600,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: null,
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: '',
      [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 0,
    },
    { forceCalculateTotals: true }
  );
  const rec2: PayrollRecord = {
    ...rec1,
    payrollRecordId: '2026-11_EMP102',
    employeeId: 'EMP102',
    netSalary: noOtNoDedCalc.netSalary,
    salaryFields: noOtNoDedCalc.salaryFields,
    overtimeRecords: [],
    customAllowances: [],
    customDeductions: [],
  };
  const detail2 = formatTelegramSalaryDetails(rec2);
  assert.ok(!detail2.includes('Overtime:'), 'Must hide overtime when 0');
  assert.ok(!detail2.includes('<b>C. Deductions</b>'), 'Must hide empty deductions section');
  assert.ok(!detail2.includes('$0.00'), 'Must NOT display $0.00 for empty optional fields');

  // Scenario 7: Zero actual attendance (0 attendance stays visible; earned basic is $0.00)
  const zeroAttCalc = calculatePayrollBreakdown(
    {
      [PAYROLL_KEYS.BASIC_SALARY]: 520,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 0,
    },
    { forceCalculateTotals: true }
  );
  const recZeroAtt: PayrollRecord = {
    ...rec1,
    payrollRecordId: '2026-11_EMP103',
    employeeId: 'EMP103',
    netSalary: zeroAttCalc.netSalary,
    salaryFields: zeroAttCalc.salaryFields,
    overtimeRecords: [],
    customAllowances: [],
    customDeductions: [],
  };
  const detailZeroAtt = formatTelegramSalaryDetails(recZeroAtt);
  assert.ok(detailZeroAtt.includes('Attendance: 0 / 26 days'));
  assert.ok(detailZeroAtt.includes('Earned Basic Salary: $0.00'));
  assert.ok(detailZeroAtt.includes('<b>Net Salary: $0.00</b>'));

  // Scenario 8: No HR contact configured (disabled / missing / null)
  assert.strictEqual(buildSalaryInlineKeyboard('2026-11_EMP101', null, false).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryDetailInlineKeyboard('2026-11_EMP101', { displayName: 'HR', telegramUsername: '', isEnabled: true }, false).inline_keyboard.length, 1);

  // Scenario 9: Already confirmed salary shows ☑️ Confirmed Salary & blocks duplicate confirmation
  const kbConfirmed = buildSalaryInlineKeyboard('2026-11_EMP101', hrContact, true);
  assert.deepStrictEqual(kbConfirmed.inline_keyboard[0][1], {
    text: CONFIRMED_SALARY_BUTTON_TEXT,
    callback_data: 'confirmed_done:2026-11_EMP101',
  });
});

test('Scenario 10: Two employees receive isolated private notifications & details and cross-employee access is blocked', async () => {
  const empA: Employee = {
    employeeId: 'EMP_A',
    employeeName: 'Dara Pov',
    position: 'Supervisor',
    abaAccount: '111000111',
    abaAccountName: 'POV DARA',
    telegramUsername: '@dara_pov',
    telegramChatId: '100000001',
    status: 'active',
    createdDate: '2026-01-01',
    updatedDate: '2026-11-01',
  };
  const empB: Employee = {
    employeeId: 'EMP_B',
    employeeName: 'Kosal Nhem',
    position: 'Driver',
    abaAccount: '222000222',
    abaAccountName: 'NHEM KOSAL',
    telegramUsername: '@kosal_nhem',
    telegramChatId: '200000002',
    status: 'active',
    createdDate: '2026-01-01',
    updatedDate: '2026-11-01',
  };

  const recA: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_A',
    employeeId: 'EMP_A',
    payrollMonth: '2026-11',
    employeeName: 'Dara Pov',
    position: 'Supervisor',
    telegramChatId: '100000001',
    netSalary: 1200,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 1200,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };
  const recB: PayrollRecord = {
    payrollRecordId: '2026-11_EMP_B',
    employeeId: 'EMP_B',
    payrollMonth: '2026-11',
    employeeName: 'Kosal Nhem',
    position: 'Driver',
    telegramChatId: '200000002',
    netSalary: 650,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 650,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2026-11-01',
    updatedDate: '2026-11-01',
  };

  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const claimed = new Set<string>();

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => null,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => {
      if (id === recA.payrollRecordId) return { ...recA };
      if (id === recB.payrollRecordId) return { ...recB };
      return null;
    },
    getEmployee: async (employeeId) => {
      if (employeeId === 'EMP_A') return empA;
      if (employeeId === 'EMP_B') return empB;
      return null;
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: sentMessages.length + 10 } };
    },
    editMessageReplyMarkup: async () => ({ ok: true }),
    deleteMessage: async () => ({ ok: true }),
  };

  // Employee A taps detail for their own record
  await processTelegramUpdate(
    {
      update_id: 910000001,
      callback_query: {
        id: 'cb_empA',
        from: { id: 100000001 },
        message: { message_id: 1, chat: { id: 100000001 } },
        data: 'detail:2026-11_EMP_A',
      },
    },
    'dummy-token',
    deps
  );

  // Employee B taps detail for their own record
  await processTelegramUpdate(
    {
      update_id: 910000002,
      callback_query: {
        id: 'cb_empB',
        from: { id: 200000002 },
        message: { message_id: 2, chat: { id: 200000002 } },
        data: 'detail:2026-11_EMP_B',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(sentMessages.length, 2);
  assert.strictEqual(sentMessages[0].chatId, '100000001');
  assert.ok(sentMessages[0].text.includes('******0111'));
  assert.ok(!sentMessages[0].text.includes('111000111'));
  assert.ok(sentMessages[0].text.includes('POV DARA'));
  assert.ok(!sentMessages[0].text.includes('222000222'));
  assert.ok(!sentMessages[0].text.includes('******0222'));

  assert.strictEqual(sentMessages[1].chatId, '200000002');
  assert.ok(sentMessages[1].text.includes('******0222'));
  assert.ok(!sentMessages[1].text.includes('222000222'));
  assert.ok(sentMessages[1].text.includes('NHEM KOSAL'));
  assert.ok(!sentMessages[1].text.includes('111000111'));
  assert.ok(!sentMessages[1].text.includes('******0111'));

  // Employee B tries to access Employee A's salary detail -> blocked
  await processTelegramUpdate(
    {
      update_id: 910000003,
      callback_query: {
        id: 'cb_cross',
        from: { id: 200000002 },
        message: { message_id: 2, chat: { id: 200000002 } },
        data: 'detail:2026-11_EMP_A',
      },
    },
    'dummy-token',
    deps
  );

  const crossAlert = callbackAnswers.find((c) => c.id === 'cb_cross');
  assert.strictEqual(crossAlert?.showAlert, true);
  assert.ok(crossAlert?.text?.includes('Security Verification Failed'));
  assert.ok(!sentMessages[2].text.includes('111000111'));
  assert.ok(!sentMessages[2].text.includes('******0111'));
  assert.ok(!sentMessages[2].text.includes('Dara Pov'));
});

test('MM-YYYY formatting across all Telegram messages and dual-entry English confirmation popup workflow', async () => {
  assert.strictEqual(formatTelegramPayrollMonth('2026-12'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('2026-12-01'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('2026_12'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('2027-01'), '01-2027');
  assert.strictEqual(formatTelegramPayrollMonth('2027-1'), '01-2027');
  assert.strictEqual(formatTelegramPayrollMonth('2027-02'), '02-2027');
  assert.strictEqual(formatTelegramPayrollMonth('2027-10'), '10-2027');
  assert.strictEqual(formatTelegramPayrollMonth('December 2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('December, 2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('December-2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('Dec 2026'), '12-2026');
  assert.strictEqual(formatTelegramPayrollMonth('January 2027'), '01-2027');
  assert.strictEqual(formatTelegramPayrollMonth('February 2027'), '02-2027');
  assert.strictEqual(formatTelegramPayrollMonth('October 2027'), '10-2027');

  const promptText = buildCompactConfirmPromptText({ payrollMonth: 'December 2026', netSalary: 100 });
  assert.strictEqual(
    promptText,
    [
      '<b>Confirm Salary</b>',
      '',
      'Are you sure you want to confirm your salary for 12-2026?',
      '',
      'Net Salary: $100.00',
      '',
      'Please confirm only after reviewing your salary details.',
    ].join('\n')
  );
  assert.ok(!promptText.includes('December 2026'));
  const promptJan2027 = buildCompactConfirmPromptText({ payrollMonth: '2027-01', netSalary: 100 });
  assert.ok(promptJan2027.includes('Are you sure you want to confirm your salary for 01-2027?'));
  assert.equal(/[\u1780-\u17FF]/.test(promptJan2027), false);

  // Main notification, details, and popup also convert empty payrollMonth via payrollRecordId prefix
  const fallbackRec: PayrollRecord = {
    payrollRecordId: '2026-12_EMP_FALLBACK',
    employeeId: 'EMP_FALLBACK',
    payrollMonth: '',
    employeeName: 'Dara Test',
    position: 'Staff',
    telegramChatId: '555666777',
    netSalary: 250,
    salaryFields: { [PAYROLL_KEYS.BASIC_SALARY]: 250 },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2026-12-01',
    updatedDate: '2026-12-01',
  };
  const fallbackMain = formatTelegramSalaryNotification(fallbackRec, { monthTitle: 'December 2026' });
  const fallbackDetail = formatTelegramSalaryDetails(fallbackRec, 'December 2026');
  assert.ok(fallbackMain.includes('12-2026') && !fallbackMain.includes('December 2026'));
  assert.ok(fallbackDetail.includes('12-2026') && !fallbackDetail.includes('December 2026'));

  const promptKb = buildCompactConfirmPromptKeyboard('2026-12_EMP_DUAL', 300, true);
  assert.strictEqual(promptKb.inline_keyboard.length, 1);
  assert.strictEqual(promptKb.inline_keyboard[0][0].text, 'Close');
  assert.strictEqual(promptKb.inline_keyboard[0][1].text, 'Confirm');

  let record: PayrollRecord = {
    payrollRecordId: '2026-12_EMP_DUAL',
    employeeId: 'EMP_DUAL',
    payrollMonth: '2026-12',
    employeeName: 'Sokha Keo',
    position: 'Coordinator',
    telegramChatId: '555666777',
    netSalary: 100,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 100,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2026-12-01',
    updatedDate: '2026-12-01',
  };

  let confirmSaves = 0;
  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const deletedMessages: Array<{ chatId: string; msgId: number }> = [];
  const editedMarkups: Array<{ chatId: string; msgId: number; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const claimed = new Set<string>();

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => ({
      displayName: 'HR Team',
      telegramUsername: '@pw_hr',
      isEnabled: true,
    }),
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      claimed.add(String(id));
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      if (recordId !== record.payrollRecordId) return { status: 'not_found' };
      if (String(chatId) !== String(record.telegramChatId)) return { status: 'unauthorized' };
      if (record.confirmationStatus === 'confirmed') {
        return { status: 'already_confirmed', record };
      }
      confirmSaves += 1;
      record = {
        ...record,
        confirmationStatus: 'confirmed',
        confirmedAt: '2026-12-05T10:00:00.000Z',
      };
      return { status: 'confirmed', record };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 700 + sentMessages.length } };
    },
    deleteMessage: async (_t, chatId, msgId) => {
      deletedMessages.push({ chatId, msgId });
      return { ok: true };
    },
    editMessageReplyMarkup: async (_t, chatId, msgId, replyMarkup) => {
      editedMarkups.push({ chatId, msgId, replyMarkup });
      return { ok: true };
    },
  };

  // 1. Tap confirm on main notification (501) -> opens English confirmation popup; status remains pending
  await processTelegramUpdate(
    {
      update_id: 920000001,
      callback_query: {
        id: 'cb_main_confirm',
        from: { id: 555666777 },
        message: {
          message_id: 501,
          chat: { id: 555666777 },
          reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, null, false),
        },
        data: 'confirm:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'pending');
  assert.strictEqual(confirmSaves, 0);
  assert.strictEqual(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes('<b>Confirm Salary</b>'));
  assert.ok(sentMessages[0].text.includes('Are you sure you want to confirm your salary for 12-2026?'));
  assert.ok(sentMessages[0].text.includes('Net Salary: $100.00'));
  assert.ok(sentMessages[0].text.includes('Please confirm only after reviewing your salary details.'));
  assert.strictEqual(sentMessages[0].replyMarkup.inline_keyboard[0][0].text, 'Close');
  assert.strictEqual(sentMessages[0].replyMarkup.inline_keyboard[0][1].text, 'Confirm');

  // 2. Tap Close -> closes popup (701), status stays pending, 0 confirmation saves
  const cancelData = sentMessages[0].replyMarkup.inline_keyboard[0][0].callback_data;
  await processTelegramUpdate(
    {
      update_id: 920000002,
      callback_query: {
        id: 'cb_cancel_popup',
        from: { id: 555666777 },
        message: { message_id: 701, chat: { id: 555666777 } },
        data: cancelData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'pending');
  assert.strictEqual(confirmSaves, 0);
  assert.strictEqual(deletedMessages.length, 1);
  assert.strictEqual(deletedMessages[0].msgId, 701);

  // 3. Tap detail button -> displays 12-2026 (no month name) and deletes original Summary message 501
  await processTelegramUpdate(
    {
      update_id: 920000003,
      callback_query: {
        id: 'cb_detail',
        from: { id: 555666777 },
        message: {
          message_id: 501,
          chat: { id: 555666777 },
          reply_markup: buildSalaryInlineKeyboard(record.payrollRecordId, null, false),
        },
        data: 'detail:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sentMessages.length, 2);
  assert.ok(sentMessages[1].text.includes('• Payroll Month: 12-2026'));
  assert.ok(!sentMessages[1].text.includes('December 2026'));
  assert.equal(/[\u1780-\u17FF]/.test(sentMessages[1].text), false);
  assert.strictEqual(deletedMessages.length, 2);
  assert.strictEqual(deletedMessages[1].msgId, 501);

  // 4. Tap confirm from detail message (702) -> opens same English confirmation popup (703)
  await processTelegramUpdate(
    {
      update_id: 920000004,
      callback_query: {
        id: 'cb_detail_confirm',
        from: { id: 555666777 },
        message: {
          message_id: 702,
          chat: { id: 555666777 },
          reply_markup: buildSalaryDetailInlineKeyboard(record.payrollRecordId, null, false),
        },
        data: 'confirm:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sentMessages.length, 3);
  assert.strictEqual(sentMessages[2].replyMarkup.inline_keyboard[0][0].text, 'Close');
  assert.strictEqual(sentMessages[2].replyMarkup.inline_keyboard[0][1].text, 'Confirm');

  // 5. Tap final Confirm -> saves confirmation once, closes popup (703), updates detail message keyboard (702) (no extra success message)
  const finalConfirmData = sentMessages[2].replyMarkup.inline_keyboard[0][1].callback_data;
  await processTelegramUpdate(
    {
      update_id: 920000005,
      callback_query: {
        id: 'cb_final_confirm',
        from: { id: 555666777 },
        message: { message_id: 703, chat: { id: 555666777 } },
        data: finalConfirmData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(record.confirmationStatus, 'confirmed');
  assert.strictEqual(confirmSaves, 1);
  assert.ok(record.confirmedAt);
  assert.strictEqual(sentMessages.length, 3, 'Must NOT send any additional confirmation success message');
  assert.strictEqual(deletedMessages.length, 3);
  assert.strictEqual(deletedMessages[2].msgId, 703);
  assert.strictEqual(editedMarkups.length, 1);
  assert.strictEqual(editedMarkups[0].msgId, 702);
  assert.strictEqual(editedMarkups[0].replyMarkup.inline_keyboard[0][0].text, CONFIRMED_SALARY_BUTTON_TEXT);

  // 6. Repeat confirm attempt -> English alert and no duplicate confirmation save
  await processTelegramUpdate(
    {
      update_id: 920000006,
      callback_query: {
        id: 'cb_repeat_confirm',
        from: { id: 555666777 },
        message: { message_id: 501, chat: { id: 555666777 } },
        data: 'confirm:2026-12_EMP_DUAL',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(confirmSaves, 1);
  const repeatAns = callbackAnswers.find((c) => c.id === 'cb_repeat_confirm');
  assert.strictEqual(repeatAns?.text, 'This salary has already been confirmed.');
});

test('parseTelegramCallbackData strictly isolates every Telegram button action without bleed or ambiguity', () => {
  assert.deepStrictEqual(parseTelegramCallbackData('detail:2027-01_EMP001'), {
    kind: 'detail',
    action: 'detail',
    recordId: '2027-01_EMP001',
  });
  assert.deepStrictEqual(parseTelegramCallbackData('  view_details:2027-01_EMP001  '), {
    kind: 'detail',
    action: 'view_details',
    recordId: '2027-01_EMP001',
  });
  assert.deepStrictEqual(parseTelegramCallbackData('confirm:2027-01_EMP001'), {
    kind: 'confirm_prompt',
    action: 'confirm',
    recordId: '2027-01_EMP001',
  });
  assert.deepStrictEqual(parseTelegramCallbackData('cf:1:500:2027-01_EMP001'), {
    kind: 'confirm_final',
    action: 'cf',
    recordId: '2027-01_EMP001',
    origMsgId: 500,
    hasDetailBtn: true,
  });
  assert.deepStrictEqual(parseTelegramCallbackData('cc:2027-01_EMP001'), {
    kind: 'confirm_cancel',
    action: 'cc',
    recordId: '2027-01_EMP001',
  });
  assert.deepStrictEqual(parseTelegramCallbackData('confirmed_done:2027-01_EMP001'), {
    kind: 'confirmed_done',
    action: 'confirmed_done',
    recordId: '2027-01_EMP001',
  });
  assert.deepStrictEqual(parseTelegramCallbackData(''), { kind: 'invalid' });
  assert.deepStrictEqual(parseTelegramCallbackData('   '), { kind: 'invalid' });
  assert.deepStrictEqual(parseTelegramCallbackData('contact_hr:123'), {
    kind: 'unknown',
    action: 'contact_hr',
    payload: '123',
  });
});

test('Telegram Notification Summary Deletion After Details (Exact Execution Order + Failure Preserves Summary + Backend Restart)', async () => {
  const hrContact: HrContactSettings = {
    displayName: 'HR Support',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  let record: PayrollRecord = {
    id: '2027-01_EMP900',
    payrollRecordId: '2027-01_EMP900',
    employeeId: 'EMP900',
    payrollMonth: '2027-01',
    employeeName: 'Sokha Vann',
    position: 'Finance',
    telegramChatId: '777111222',
    netSalary: 950,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 950,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    telegramMessageId: 900,
    confirmationStatus: 'pending',
    createdDate: '2027-01-25T00:00:00.000Z',
    updatedDate: '2027-01-25T00:00:00.000Z',
  };

  const claimed = new Set<string>();
  const callOrder: string[] = [];
  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const callbackAnswers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const editedMarkups: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const deletedMessages: Array<{ chatId: string; messageId: number }> = [];
  let atomicConfirmCalls = 0;
  let saveConfirmCalls = 0;
  let failNextSend = false;

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const key = String(id);
      callOrder.push(`claimUpdateId:${key}`);
      if (claimed.has(key)) return false;
      claimed.add(key);
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      atomicConfirmCalls += 1;
      if (recordId !== record.payrollRecordId) return { status: 'not_found' };
      if (String(chatId) !== String(record.telegramChatId)) return { status: 'unauthorized' };
      if (record.confirmationStatus === 'confirmed') {
        return { status: 'already_confirmed', record: { ...record } };
      }
      record = {
        ...record,
        confirmationStatus: 'confirmed',
        confirmedAt: '2027-01-26T09:00:00.000Z',
        confirmedByChatId: chatId,
      };
      return { status: 'confirmed', record: { ...record } };
    },
    recordConfirmationFn: async () => {
      saveConfirmCalls += 1;
    },
    answerCallback: async (_t, id, text, showAlert) => {
      callOrder.push(`answerCallback:${id}`);
      callbackAnswers.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      callOrder.push('sendMessage');
      if (failNextSend) {
        failNextSend = false;
        return { ok: false, error_code: 502, description: 'Temporary Telegram gateway timeout' };
      }
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 1000 + sentMessages.length } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      callOrder.push(`editMessageReplyMarkup:${messageId}`);
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true };
    },
    deleteMessage: async (_t, chatId, messageId) => {
      callOrder.push(`deleteMessage:${messageId}`);
      deletedMessages.push({ chatId, messageId });
      return { ok: true };
    },
  };

  // Verify Notification Summary keyboard initially contains all 3 English buttons
  const summaryKb = buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false);
  assert.deepStrictEqual(summaryKb.inline_keyboard, [
    [
      { text: 'Details', callback_data: 'detail:2027-01_EMP900' },
      { text: 'Confirm', callback_data: 'confirm:2027-01_EMP900' },
    ],
    [{ text: 'HR Support', url: 'https://t.me/primeway_hr_team' }],
  ]);

  // Failure Scenario: Details sending fails -> original Notification Summary MUST remain intact and error returned for retry
  failNextSend = true;
  const failedDetailRes = await processTelegramUpdate(
    {
      update_id: 950000000,
      callback_query: {
        id: 'cb_detail_fail',
        from: { id: 777111222 },
        message: { message_id: 900, chat: { id: 777111222 }, reply_markup: summaryKb },
        data: 'detail:2027-01_EMP900',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(failedDetailRes, false, 'Failed Details send must return false');
  assert.strictEqual(sentMessages.length, 0, 'No Details message sent on failure');
  assert.strictEqual(deletedMessages.length, 0, 'MUST NOT delete original Summary if Details sending fails');
  assert.strictEqual(editedMarkups.length, 0, 'MUST NOT edit original buttons if Details sending fails');
  assert.strictEqual(
    claimed.has('950000000'),
    true,
    'update_id must be atomically claimed BEFORE sendMessage so webhook retries of the same update_id can never double-send'
  );
  assert.strictEqual(atomicConfirmCalls, 0);
  const failAns = callbackAnswers.find((c) => c.id === 'cb_detail_fail');
  assert.strictEqual(failAns?.showAlert, true, 'Failed Details send must return an error alert so employee can retry');

  // Success Scenario: Employee clicks Details again -> claimUpdateId -> send Full Salary Details -> delete original Summary message_id=900 -> answerCallbackQuery
  callOrder.length = 0;
  const detailRes1 = await processTelegramUpdate(
    {
      update_id: 950000001,
      callback_query: {
        id: 'cb_indep_detail_1',
        from: { id: 777111222 },
        message: { message_id: 900, chat: { id: 777111222 }, reply_markup: summaryKb },
        data: 'detail:2027-01_EMP900',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(detailRes1, true);
  assert.deepStrictEqual(
    callOrder,
    ['claimUpdateId:950000001', 'sendMessage', 'deleteMessage:900', 'answerCallback:cb_indep_detail_1'],
    'Exact sequence must be: atomic claimUpdateId -> send Full Salary Details -> delete original Summary -> answer callback query'
  );
  assert.strictEqual(sentMessages.length, 1, 'Clicking Details must send ONLY the Full Salary Details message');
  assert.ok(sentMessages[0].text.includes('Prime Way – Full Salary Details'));
  assert.ok(!sentMessages[0].text.includes('<b>Confirm Salary</b>'), 'Must NOT send confirmation prompt on Details click');

  // Verify ORIGINAL Notification Summary message (chat_id=777111222, message_id=900) was automatically deleted
  assert.strictEqual(deletedMessages.length, 1, 'deleteMessage must be called once on original Notification Summary');
  assert.deepStrictEqual(deletedMessages[0], {
    chatId: '777111222',
    messageId: 900,
  });
  assert.strictEqual(editedMarkups.length, 0);
  assert.strictEqual(atomicConfirmCalls, 0, 'Clicking Details must NEVER execute Confirm automatically');
  assert.strictEqual(saveConfirmCalls, 0, 'Clicking Details must NEVER create a confirmation record');
  assert.strictEqual(record.confirmationStatus, 'pending', 'Record must remain pending after viewing Details');

  // Verify Full Salary Details message remains visible with passive Confirm & Contact HR buttons
  const detailKb = sentMessages[0].replyMarkup;
  assert.deepStrictEqual(detailKb.inline_keyboard, [
    [{ text: 'Confirm', callback_data: 'confirm:2027-01_EMP900' }],
    [{ text: 'HR Support', url: 'https://t.me/primeway_hr_team' }],
  ]);
  const contactBtn = detailKb.inline_keyboard[1][0];
  assert.strictEqual(contactBtn.url, 'https://t.me/primeway_hr_team');
  assert.strictEqual(contactBtn.callback_data, undefined, 'Contact button must be a passive Telegram URL button, never auto-triggered');

  // Simulate backend restart -> manual Confirm on Full Salary Details still executes cleanly once
  resetTelegramRuntimeMemoryForTests();

  const confirmPromptRes = await processTelegramUpdate(
    {
      update_id: 950000005,
      callback_query: {
        id: 'cb_indep_confirm_prompt',
        from: { id: 777111222 },
        message: { message_id: 1001, chat: { id: 777111222 }, reply_markup: detailKb },
        data: 'confirm:2027-01_EMP900',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(confirmPromptRes, true);
  assert.strictEqual(sentMessages.length, 2);
  assert.ok(sentMessages[1].text.includes('<b>Confirm Salary</b>'));
  assert.ok(sentMessages[1].text.includes('Are you sure you want to confirm your salary for 01-2027?'));
  assert.strictEqual(atomicConfirmCalls, 0, 'Prompt step must not confirm before final Confirm click');

  resetTelegramRuntimeMemoryForTests();

  const finalConfirmCallbackData = sentMessages[1].replyMarkup.inline_keyboard[0][1].callback_data;
  const finalConfirmRes = await processTelegramUpdate(
    {
      update_id: 950000006,
      callback_query: {
        id: 'cb_indep_confirm_final',
        from: { id: 777111222 },
        message: { message_id: 1002, chat: { id: 777111222 } },
        data: finalConfirmCallbackData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(finalConfirmRes, true);
  assert.strictEqual(atomicConfirmCalls, 1, 'Manual final Confirm executes confirmation exactly once');
  assert.strictEqual(saveConfirmCalls, 1);
  assert.strictEqual(record.confirmationStatus, 'confirmed');
  assert.strictEqual(sentMessages.length, 2, 'No additional confirmation success message should be sent');
  assert.strictEqual(deletedMessages.length, 2);
  assert.strictEqual(editedMarkups.length, 1);
  assert.strictEqual(editedMarkups[0].messageId, 1001);
  assert.strictEqual(editedMarkups[0].replyMarkup.inline_keyboard[0][0].text, CONFIRMED_SALARY_BUTTON_TEXT);

  // Duplicate Confirm attempt is cleanly blocked
  await processTelegramUpdate(
    {
      update_id: 950000007,
      callback_query: {
        id: 'cb_indep_confirm_dup',
        from: { id: 777111222 },
        message: { message_id: 1001, chat: { id: 777111222 } },
        data: 'confirm:2027-01_EMP900',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(atomicConfirmCalls, 1, 'Duplicate confirm must not re-confirm');
  assert.strictEqual(saveConfirmCalls, 1);
  const dupAns = callbackAnswers.find((c) => c.id === 'cb_indep_confirm_dup');
  assert.strictEqual(dupAns?.text, 'This salary has already been confirmed.');
  assert.strictEqual(dupAns?.showAlert, true);
});

test('Telegram Details Hardening: missing message_id guard, transient delete retry, permanent failure sync, and deleted Summary skipped on Confirm', async () => {
  resetTelegramRuntimeMemoryForTests();

  const hrContact: HrContactSettings = {
    displayName: 'Prime Way HR',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  const record: PayrollRecord = {
    id: '2027-02_EMP910',
    payrollRecordId: '2027-02_EMP910',
    employeeId: 'EMP910',
    employeeName: 'Dara Test',
    position: 'QA Engineer',
    payrollMonth: '2027-02',
    telegramChatId: '777222333',
    netSalary: 500,
    salaryFields: {
      'ឈ្មោះ / 姓名': 'Dara Test',
      'មុខតំណែង / 职位': 'QA Engineer',
      'ប្រាក់ខែមូលដ្ឋាន / 基本工资': 500,
      'ថ្ងៃត្រូវធ្វើការ / 应出勤天数': 26,
      'ថ្ងៃមកធ្វើការ / 实际出勤天数': 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2027-02-25T00:00:00.000Z',
    updatedDate: '2027-02-25T00:00:00.000Z',
  };

  const summaryKb = buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false);
  const claimedMeta: Array<{ id: string; command?: string }> = [];
  const editedCalls: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const deletedCalls: Array<{ chatId: string; messageId: number }> = [];
  const sentMsgs: Array<{ text: string; replyMarkup?: any; msgId?: number }> = [];
  let atomicConfirms = 0;

  let sendMode: 'missing_id' | 'ok' = 'missing_id';
  let deleteMode: 'transient_then_ok' | 'permanent_400' | 'ok' = 'transient_then_ok';
  let deleteAttempts = 0;
  let nextMsgId = 2000;

  const deps: TelegramUpdateDeps = {
    isUpdateProcessed: async (id) => claimedMeta.some((c) => c.id === String(id)),
    claimUpdateId: async (id, meta) => {
      claimedMeta.push({ id: String(id), command: meta?.command });
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? record : null),
    getEmployee: async () => null,
    getHrContact: async () => hrContact,
    sendMessage: async (_t, _chatId, text, replyMarkup) => {
      if (sendMode === 'missing_id') {
        return { ok: true, result: {} }; // No valid message_id returned by Telegram
      }
      const msgId = ++nextMsgId;
      sentMsgs.push({ text, replyMarkup, msgId });
      return { ok: true, result: { message_id: msgId } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      editedCalls.push({ chatId, messageId, replyMarkup });
      return { ok: true, result: { message_id: messageId, chat: { id: Number(chatId) } } };
    },
    deleteMessage: async (_t, chatId, messageId) => {
      deleteAttempts++;
      deletedCalls.push({ chatId, messageId });
      if (deleteMode === 'transient_then_ok' && deleteAttempts === 1) {
        return { ok: false, error_code: 502, description: 'Bad Gateway' };
      }
      if (deleteMode === 'permanent_400') {
        return { ok: false, error_code: 400, description: "Bad Request: message can't be deleted" };
      }
      return { ok: true };
    },
    answerCallback: async () => ({ ok: true }),
    confirmSalaryAtomically: async () => {
      atomicConfirms++;
      record.confirmationStatus = 'confirmed';
      return { status: 'confirmed', record };
    },
  };

  // 1. If Telegram returns ok=true WITHOUT a valid message_id, do NOT delete original Summary
  const missingIdOk = await processTelegramUpdate(
    {
      update_id: 960000001,
      callback_query: {
        id: 'cb_missing_id',
        from: { id: 777222333 },
        message: { message_id: 1900, chat: { id: 777222333 }, reply_markup: summaryKb },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(missingIdOk, false);
  assert.strictEqual(deletedCalls.length, 0, 'Must NOT delete Summary when sendMessage lacks valid message_id');

  // 2. Permanent 400 error on deleteMessage is not retried and update_id was claimed atomically before sendMessage
  sendMode = 'ok';
  deleteMode = 'permanent_400';
  deleteAttempts = 0;
  const permFailOk = await processTelegramUpdate(
    {
      update_id: 960000002,
      callback_query: {
        id: 'cb_perm_fail',
        from: { id: 777222333 },
        message: { message_id: 1901, chat: { id: 777222333 }, reply_markup: summaryKb },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(permFailOk, true);
  assert.strictEqual(deleteAttempts, 1, 'Permanent 400 error must not be retried');
  assert.strictEqual(
    claimedMeta.find((c) => c.id === '960000002')?.command,
    'detail',
    'update_id must be atomically claimed before sendMessage'
  );

  // 3. Employee first clicks Confirm on Notification Summary (msg 1900) to open popup
  await processTelegramUpdate(
    {
      update_id: 960000003,
      callback_query: {
        id: 'cb_open_confirm_first',
        from: { id: 777222333 },
        message: { message_id: 1900, chat: { id: 777222333 }, reply_markup: summaryKb },
        data: `confirm:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  const popupConfirmData = sentMsgs[sentMsgs.length - 1].replyMarkup.inline_keyboard[0][1].callback_data;
  assert.ok(popupConfirmData.startsWith('cf:1:1900:'));

  // 4. Before answering popup, employee clicks Details on msg 1900 -> transient 502 retries once & deletes 1900!
  deleteMode = 'transient_then_ok';
  deleteAttempts = 0;
  deletedCalls.length = 0;
  const retryOk = await processTelegramUpdate(
    {
      update_id: 960000004,
      callback_query: {
        id: 'cb_detail_retry_ok',
        from: { id: 777222333 },
        message: { message_id: 1900, chat: { id: 777222333 }, reply_markup: summaryKb },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(retryOk, true);
  assert.strictEqual(deleteAttempts, 2, 'Transient 502 error on deleteMessage should trigger exactly 1 retry');
  assert.deepStrictEqual(deletedCalls[1], {
    chatId: '777222333',
    messageId: 1900,
  });
  assert.strictEqual(claimedMeta.find((c) => c.id === '960000004')?.command, 'detail');

  // 5. Employee then clicks final Confirm on the earlier popup -> MUST NOT edit deleted msg 1900,
  //    and MUST synchronize existing Full Details (2003) and undeleted Summary (1901)!
  editedCalls.length = 0;
  await processTelegramUpdate(
    {
      update_id: 960000005,
      callback_query: {
        id: 'cb_final_confirm_after_detail',
        from: { id: 777222333 },
        message: { message_id: 2002, chat: { id: 777222333 } },
        data: popupConfirmData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(atomicConfirms, 1);
  assert.strictEqual(
    editedCalls.some((c) => c.messageId === 1900),
    false,
    'Final Confirm from earlier popup must NOT attempt to edit deleted Notification Summary msg 1900'
  );
  assert.strictEqual(
    editedCalls.some((c) => c.messageId === 1901 && c.replyMarkup.inline_keyboard[0][1].text === CONFIRMED_SALARY_BUTTON_TEXT),
    true,
    'Undeleted Summary 1901 must be synchronized to ☑️ Confirmed Salary'
  );
  assert.strictEqual(
    editedCalls.some((c) => c.messageId === 2003 && c.replyMarkup.inline_keyboard[0][0].text === CONFIRMED_SALARY_BUTTON_TEXT),
    true,
    'Existing Full Salary Details 2003 must be synchronized to ☑️ Confirmed Salary'
  );
});

test('Telegram Details Deduplication (Tests A–E): exactly 1 message per valid click, atomic pre-send claim across concurrent & multi-instance processing, new clicks allowed, and button removal preserved', async () => {
  resetTelegramRuntimeMemoryForTests();

  const hrContact: HrContactSettings = {
    displayName: 'Prime Way HR',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  const record: PayrollRecord = {
    id: '2027-03_EMP950',
    payrollRecordId: '2027-03_EMP950',
    employeeId: 'EMP950',
    employeeName: 'Bora Chann',
    position: 'Product Lead',
    payrollMonth: '2027-03',
    telegramChatId: '888444111',
    netSalary: 1200,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 1200,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2027-03-25T00:00:00.000Z',
    updatedDate: '2027-03-25T00:00:00.000Z',
  };

  const summaryKb = buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false);

  // Shared Firestore-like atomic store across simulated instances (only ONE create wins per update_id)
  const firestoreTelegramUpdates = new Set<string>();
  const sentDetails: Array<{ chatId: string; text: string; msgId: number }> = [];
  const editedMarkups: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const deletedMsgs: Array<{ chatId: string; messageId: number }> = [];
  const eventTrace: string[] = [];
  let atomicConfirmCalls = 0;
  let nextSentMsgId = 3000;

  const createDeps = (opts?: { simulateSlowAsyncGap?: boolean }): TelegramUpdateDeps => ({
    getHrContact: async () => hrContact,
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    getEmployee: async () => {
      if (opts?.simulateSlowAsyncGap) {
        await new Promise((r) => setTimeout(r, 15));
      }
      return null;
    },
    isUpdateProcessed: async (id) => {
      if (opts?.simulateSlowAsyncGap) {
        await new Promise((r) => setTimeout(r, 10));
      }
      return firestoreTelegramUpdates.has(String(id));
    },
    claimUpdateId: async (id) => {
      const key = String(id);
      if (opts?.simulateSlowAsyncGap) {
        await new Promise((r) => setTimeout(r, 10));
      }
      // Atomic Firestore createDocument semantics: first caller wins (true), all others get 409 (false)
      if (firestoreTelegramUpdates.has(key)) {
        eventTrace.push(`claim_rejected:${key}`);
        return false;
      }
      firestoreTelegramUpdates.add(key);
      eventTrace.push(`claim_won:${key}`);
      return true;
    },
    sendMessage: async (_t, chatId, text) => {
      const msgId = ++nextSentMsgId;
      eventTrace.push(`sendMessage:${msgId}`);
      sentDetails.push({ chatId, text, msgId });
      return { ok: true, result: { message_id: msgId } };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      eventTrace.push(`editMessageReplyMarkup:${messageId}`);
      editedMarkups.push({ chatId, messageId, replyMarkup });
      return { ok: true, result: { message_id: messageId, chat: { id: Number(chatId) } } };
    },
    deleteMessage: async (_t, chatId, messageId) => {
      deletedMsgs.push({ chatId, messageId });
      return { ok: true };
    },
    answerCallback: async () => ({ ok: true }),
    confirmSalaryAtomically: async () => {
      atomicConfirmCalls += 1;
      return { status: 'confirmed', record };
    },
  });

  // TEST A (Normal Click): Click Details once -> claim atomically BEFORE sendMessage -> exactly 1 Full Salary Details message
  const updateA = {
    update_id: 970000001,
    callback_query: {
      id: 'cb_dedup_A',
      from: { id: 888444111 },
      message: { message_id: 5001, chat: { id: 888444111 }, reply_markup: summaryKb },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const resA = await processTelegramUpdate(updateA, 'dummy-token', createDeps());
  assert.strictEqual(resA, true, 'Test A: valid Details click must succeed');
  assert.strictEqual(sentDetails.length, 1, 'Test A: exactly 1 Full Salary Details message must be sent');
  assert.strictEqual(
    eventTrace.indexOf('claim_won:970000001') < eventTrace.indexOf('sendMessage:3001'),
    true,
    'Test A: atomic Firestore update_id claim must happen BEFORE sendMessage'
  );

  // TEST E (Summary Deletion): Original Notification Summary deleted after Full Details delivered; no confirmation created
  assert.strictEqual(deletedMsgs.length, 1, 'Test E: deleteMessage must be called once on original Summary');
  assert.deepStrictEqual(deletedMsgs[0], {
    chatId: '888444111',
    messageId: 5001,
  });
  assert.strictEqual(editedMarkups.length, 0, 'Test E: no editMessageReplyMarkup during Details');
  assert.strictEqual(atomicConfirmCalls, 0, 'Test E: Details click must never trigger Confirm');

  // TEST B (Duplicate Update): Process the exact same update_id twice (in-memory AND after simulated restart via Firestore) -> still only 1 message
  const resBInMem = await processTelegramUpdate(updateA, 'dummy-token', createDeps());
  assert.strictEqual(resBInMem, false, 'Test B: duplicate update_id blocked in memory');
  resetTelegramRuntimeMemoryForTests();
  const resBFirestore = await processTelegramUpdate(updateA, 'dummy-token', createDeps());
  assert.strictEqual(resBFirestore, false, 'Test B: duplicate update_id blocked via Firestore after restart');
  assert.strictEqual(sentDetails.length, 1, 'Test B: duplicate update_id must NOT send a second Full Salary Details message');

  // TEST C1 (Concurrent Processing — Same Backend Process): 2 concurrent requests with the same update_id
  const updateC1 = {
    update_id: 970000002,
    callback_query: {
      id: 'cb_dedup_C1',
      from: { id: 888444111 },
      message: { message_id: 5002, chat: { id: 888444111 }, reply_markup: summaryKb },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const [c1First, c1Second] = await Promise.all([
    processTelegramUpdate(updateC1, 'dummy-token', createDeps({ simulateSlowAsyncGap: true })),
    processTelegramUpdate(updateC1, 'dummy-token', createDeps({ simulateSlowAsyncGap: true })),
  ]);
  assert.strictEqual([c1First, c1Second].filter(Boolean).length, 1, 'Test C1: exactly 1 concurrent in-process request succeeds');
  assert.strictEqual(sentDetails.length, 2, 'Test C1: only 1 Full Salary Details message sent for updateC1');

  // TEST C2 (Concurrent Processing — Multi-Instance / Separate-Memory Race on Atomic Firestore Claim):
  // Simulates two completely isolated backend instances (e.g., Render + preview or 2 workers) receiving the same
  // update_id simultaneously where BOTH see isUpdateProcessed === false before either writes to Firestore,
  // then BOTH reach handleSalaryDetailsCallback and race on the atomic Firestore createDocument claimUpdateId.
  const updateC2Instance1 = {
    update_id: 970000003,
    callback_query: {
      id: 'cb_dedup_C2',
      from: { id: 888444111 },
      message: { message_id: 5003, chat: { id: 888444111 }, reply_markup: summaryKb },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  let releaseBothAtClaim!: () => void;
  const bothAtClaimBarrier = new Promise<void>((resolve) => {
    releaseBothAtClaim = resolve;
  });
  let enteredHandlerCount = 0;

  const instanceDeps: TelegramUpdateDeps = {
    ...createDeps(),
    isUpdateProcessed: async (id) => firestoreTelegramUpdates.has(String(id)),
    getEmployee: async () => {
      enteredHandlerCount += 1;
      if (enteredHandlerCount === 1) {
        // Clear process-local sets before starting simulated Instance 2 so it has completely isolated memory
        resetTelegramRuntimeMemoryForTests();
      } else if (enteredHandlerCount === 2) {
        releaseBothAtClaim();
      }
      await bothAtClaimBarrier;
      return null;
    },
  };

  // Start Instance 1, wait until it reaches getEmployee (which resets process-local memory), then start Instance 2
  const pInstance1 = processTelegramUpdate(updateC2Instance1, 'dummy-token', instanceDeps);
  await new Promise((r) => setTimeout(r, 10));
  const pInstance2 = processTelegramUpdate(updateC2Instance1, 'dummy-token', instanceDeps);

  const [c2Inst1, c2Inst2] = await Promise.all([pInstance1, pInstance2]);
  assert.strictEqual(
    [c2Inst1, c2Inst2].filter(Boolean).length,
    1,
    'Test C2: strictly 1 instance may win the atomic Firestore pre-send claim'
  );
  assert.strictEqual(
    sentDetails.length,
    3,
    'Test C2: multi-instance concurrent race must send strictly 1 Full Salary Details message (never 2)'
  );
  assert.ok(
    eventTrace.includes('claim_won:970000003') && eventTrace.includes('claim_rejected:970000003'),
    'Test C2: one instance must win atomic claim and the second must be rejected before sendMessage'
  );

  // TEST D (New Manual Click): New Notification Summary message with new update_id & callback_query.id -> sends 1 new message cleanly
  const updateD = {
    update_id: 970000004,
    callback_query: {
      id: 'cb_dedup_D',
      from: { id: 888444111 },
      message: { message_id: 5004, chat: { id: 888444111 }, reply_markup: summaryKb },
      data: `detail:${record.payrollRecordId}`,
    },
  };
  const resD = await processTelegramUpdate(updateD, 'dummy-token', createDeps());
  assert.strictEqual(resD, true, 'Test D: new manual click on a new Summary message must NOT be blocked by earlier callbacks');
  assert.strictEqual(sentDetails.length, 4, 'Test D: new manual click sends exactly 1 new Full Salary Details message');
  assert.deepStrictEqual(deletedMsgs[deletedMsgs.length - 1], {
    chatId: '888444111',
    messageId: 5004,
  });
});

test('Telegram /start Mobile & Desktop Support: command parsing, setMyCommands menu registration, deleted-history resilience, and Copy/Contact buttons', async () => {
  resetTelegramRuntimeMemoryForTests();

  // 1. Verify /start command recognition across Desktop, Android, iOS, deep links, and menu selection
  assert.strictEqual(isTelegramStartCommand('/start'), true);
  assert.strictEqual(isTelegramStartCommand('/START'), true);
  assert.strictEqual(isTelegramStartCommand('/start@PW_Payroll_bot'), true);
  assert.strictEqual(isTelegramStartCommand('/start welcome'), true);
  assert.strictEqual(isTelegramStartCommand('  \u200B/start  '), true);
  assert.strictEqual(isTelegramStartCommand('/starter'), false);
  assert.strictEqual(isTelegramStartCommand('hello /start'), false);
  assert.strictEqual(isTelegramStartCommand(''), false);

  // 2. Verify ensureBotStartCommandRegistered cleans duplicate scopes & duplicate /start entries and registers strictly ONE /start in default scope (never touches webhook)
  const apiCalls: Array<{ url: string; method: string; body?: any }> = [];
  const commandsByScope = new Map<string, Array<{ command: string; description: string }>>([
    [
      'default:',
      [
        { command: 'start', description: 'Duplicate 1' },
        { command: 'start', description: 'Duplicate 2' },
      ],
    ],
    ['all_private_chats:', [{ command: 'start', description: 'Private scope duplicate' }]],
    ['default:zh', [{ command: 'start', description: 'Language duplicate' }]],
  ]);

  const scopeKeyFromBody = (body: any) =>
    `${body?.scope?.type || 'default'}:${body?.language_code || ''}`;

  const mockFetch = (async (url: any, init?: any) => {
    const urlStr = String(url);
    const method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    apiCalls.push({ url: urlStr, method, body });
    const sKey = scopeKeyFromBody(body);

    if (urlStr.endsWith('/getMyCommands')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, result: commandsByScope.get(sKey) || [] }) } as any;
    }
    if (urlStr.endsWith('/deleteMyCommands')) {
      commandsByScope.delete(sKey);
      return { ok: true, status: 200, json: async () => ({ ok: true, result: true }) } as any;
    }
    if (urlStr.endsWith('/setMyCommands')) {
      commandsByScope.set(sKey, body?.commands || []);
      return { ok: true, status: 200, json: async () => ({ ok: true, result: true }) } as any;
    }
    throw new Error(`Unexpected API call: ${urlStr}`);
  }) as typeof fetch;

  const firstReg = await ensureBotStartCommandRegistered('dummy-token', { fetchFn: mockFetch });
  assert.strictEqual(firstReg.ok, true);
  assert.strictEqual(firstReg.updated, true);
  assert.deepStrictEqual(commandsByScope.get('default:'), [
    { command: 'start', description: 'Start Prime Way Payroll Bot' },
  ]);
  assert.strictEqual(commandsByScope.has('all_private_chats:'), false, 'Redundant all_private_chats scope must be deleted');
  assert.strictEqual(commandsByScope.has('default:zh'), false, 'Redundant language_code scope must be deleted');
  assert.strictEqual(
    apiCalls.some((c) => c.url.includes('Webhook') || c.url.includes('webhook')),
    false,
    'ensureBotStartCommandRegistered must NEVER touch webhook configuration'
  );

  // Second call is a clean idempotent no-op (zero setMyCommands / deleteMyCommands calls when already clean)
  apiCalls.length = 0;
  const secondReg = await ensureBotStartCommandRegistered('dummy-token', { fetchFn: mockFetch });
  assert.strictEqual(secondReg.ok, true);
  assert.strictEqual(secondReg.updated, false);
  assert.strictEqual(
    apiCalls.some((c) => c.url.endsWith('/setMyCommands') || c.url.endsWith('/deleteMyCommands')),
    false,
    'Should not write commands when single default /start is already clean'
  );

  // 3. Verify /start works identically across Desktop, Android, and iOS even after deleting conversation history
  // (zero prior messages, zero local cache, zero employee records required)
  const claimed = new Set<string>();
  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any; parseMode: any }> = [];
  const hrContact: HrContactSettings = {
    displayName: 'Contact Admin',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    getPayrollRecord: async () => null,
    getEmployee: async () => null,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    sendMessage: async (_token, chatId, text, replyMarkup, parseMode) => {
      sentMessages.push({ chatId, text, replyMarkup, parseMode });
      return { ok: true, result: { message_id: 6000 + sentMessages.length } };
    },
  };

  // Desktop /start after deleting conversation history
  const desktopStart = {
    update_id: 980000001,
    message: { message_id: 1, chat: { id: 661122334, type: 'private' }, text: '/start' },
  };
  assert.strictEqual(await processTelegramUpdate(desktopStart, 'dummy-token', deps), true);

  // Android / iOS manual /start or Menu -> /start after deleting conversation history (chat restarted, fresh state)
  resetTelegramRuntimeMemoryForTests();
  const mobileManualStart = {
    update_id: 980000002,
    message: { message_id: 1, chat: { id: 661122334, type: 'private' }, text: '/start' },
  };
  assert.strictEqual(await processTelegramUpdate(mobileManualStart, 'dummy-token', deps), true);

  // Mobile deep-link open (`https://t.me/PW_Payroll_bot?start=welcome`)
  const mobileDeepLinkStart = {
    update_id: 980000003,
    message: { message_id: 2, chat: { id: 661122334, type: 'private' }, text: '/start welcome' },
  };
  assert.strictEqual(await processTelegramUpdate(mobileDeepLinkStart, 'dummy-token', deps), true);

  // Repeated replay of the same update_id MUST NOT send duplicate welcome messages
  assert.strictEqual(await processTelegramUpdate(mobileDeepLinkStart, 'dummy-token', deps), false);
  resetTelegramRuntimeMemoryForTests();
  assert.strictEqual(await processTelegramUpdate(mobileDeepLinkStart, 'dummy-token', deps), false);

  assert.strictEqual(sentMessages.length, 3, 'Exactly 1 welcome message per valid /start (Desktop, Mobile manual, Mobile deep-link), 0 duplicates');
  for (const msg of sentMessages) {
    assert.strictEqual(msg.chatId, '661122334');
    assert.strictEqual(msg.parseMode, 'HTML');
    assert.strictEqual(msg.text, buildWelcomeMessageHtml('661122334'));
    assert.deepStrictEqual(msg.replyMarkup.inline_keyboard, [
      [{ text: 'Copy ID', copy_text: { text: '661122334' } }],
      [{ text: 'Contact Admin', url: 'https://t.me/primeway_hr_team' }],
    ]);
  }
});

test('Telegram /start Duplicate Prevention: multi-instance concurrent race on same update_id AND mobile concurrent double-/start burst send strictly ONE welcome message', async () => {
  resetTelegramRuntimeMemoryForTests();

  const hrContact: HrContactSettings = {
    displayName: 'Contact HR',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  const firestoreUpdates = new Set<string>();
  const sentWelcomes: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const trace: string[] = [];

  // 1. Multi-Instance Race (e.g. two servers/workers both polling or receiving the SAME /start update_id simultaneously)
  let releaseBothInstances!: () => void;
  const bothInstancesBarrier = new Promise<void>((resolve) => {
    releaseBothInstances = resolve;
  });
  let hrReads = 0;

  const multiInstanceDeps: TelegramUpdateDeps = {
    getHrContact: async () => {
      hrReads += 1;
      if (hrReads === 1) {
        // Simulate second completely isolated Node.js process with clean in-memory sets
        resetTelegramRuntimeMemoryForTests();
      } else if (hrReads === 2) {
        releaseBothInstances();
      }
      await bothInstancesBarrier;
      return hrContact;
    },
    isUpdateProcessed: async (id) => firestoreUpdates.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (firestoreUpdates.has(k)) {
        trace.push(`claim_rejected:${k}`);
        return false;
      }
      firestoreUpdates.add(k);
      trace.push(`claim_won:${k}`);
      return true;
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      trace.push(`send:${chatId}`);
      sentWelcomes.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 7000 + sentWelcomes.length } };
    },
  };

  const sharedStartUpdate = {
    update_id: 990000001,
    message: { message_id: 1, chat: { id: 555000111, type: 'private' }, text: '/start' },
  };

  const inst1Promise = processTelegramUpdate(sharedStartUpdate, 'dummy-token', multiInstanceDeps);
  await new Promise((r) => setTimeout(r, 10));
  const inst2Promise = processTelegramUpdate(sharedStartUpdate, 'dummy-token', multiInstanceDeps);

  const [r1, r2] = await Promise.all([inst1Promise, inst2Promise]);
  assert.strictEqual([r1, r2].filter(Boolean).length, 1, 'Strictly 1 instance wins atomic /start claim');
  assert.strictEqual(sentWelcomes.length, 1, 'Multi-instance race must send strictly ONE welcome message');
  assert.ok(
    trace.includes('claim_won:990000001') && trace.includes('claim_rejected:990000001'),
    'One instance must win atomic Firestore claim and the second must abort before sendMessage'
  );
  assert.strictEqual(
    trace.indexOf('claim_won:990000001') < trace.indexOf('send:555000111'),
    true,
    'Atomic Firestore claim must happen BEFORE sendMessage'
  );

  // 2. Simultaneous Mobile Double-/start Burst (two different update_ids arriving concurrently for the same chatId while welcome #1 is still in-flight)
  resetTelegramRuntimeMemoryForTests();
  const slowSendDeps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => firestoreUpdates.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (firestoreUpdates.has(k)) return false;
      firestoreUpdates.add(k);
      return true;
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      await new Promise((r) => setTimeout(r, 25));
      sentWelcomes.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 7000 + sentWelcomes.length } };
    },
  };

  const mobileBurst1 = {
    update_id: 990000010,
    message: { message_id: 10, chat: { id: 555000222, type: 'private' }, text: '/start' },
  };
  const mobileBurst2 = {
    update_id: 990000011,
    message: { message_id: 11, chat: { id: 555000222, type: 'private' }, text: '/start' },
  };

  const [b1, b2] = await Promise.all([
    processTelegramUpdate(mobileBurst1, 'dummy-token', slowSendDeps),
    processTelegramUpdate(mobileBurst2, 'dummy-token', slowSendDeps),
  ]);
  assert.strictEqual([b1, b2].filter(Boolean).length, 1, 'Concurrent mobile double-/start burst must send strictly ONE welcome message');
  assert.strictEqual(sentWelcomes.length, 2, 'Total welcome count after mobile burst must be +1 (not +2)');
  assert.strictEqual(firestoreUpdates.has('990000010'), true);
  assert.strictEqual(firestoreUpdates.has('990000011'), true, 'Coalesced burst update_id must be marked claimed so it is never replayed');

  // 3. Subsequent manual restart after deleting chat history (after previous welcome completed) still works cleanly once
  const restartAfterDelete = {
    update_id: 990000012,
    message: { message_id: 12, chat: { id: 555000222, type: 'private' }, text: '/start' },
  };
  const r3 = await processTelegramUpdate(restartAfterDelete, 'dummy-token', slowSendDeps);
  assert.strictEqual(r3, true, 'Restart after deleting chat history must succeed cleanly');
  assert.strictEqual(sentWelcomes.length, 3);
  assert.strictEqual(sentWelcomes[2].text, buildWelcomeMessageHtml('555000222'));
  assert.deepStrictEqual(sentWelcomes[2].replyMarkup.inline_keyboard, [
    [{ text: 'Copy ID', copy_text: { text: '555000222' } }],
    [{ text: 'Contact HR', url: 'https://t.me/primeway_hr_team' }],
  ]);

  // 4. Sequential same-second paired /start updates (e.g. mobile sends two /start together in the same second/batch)
  const pairedStart1 = {
    update_id: 990000020,
    message: { message_id: 20, date: 1700000100, chat: { id: 555000333, type: 'private' }, text: '/start' },
  };
  const pairedStart2 = {
    update_id: 990000021,
    message: { message_id: 21, date: 1700000100, chat: { id: 555000333, type: 'private' }, text: '/start' },
  };
  const p1 = await processTelegramUpdate(pairedStart1, 'dummy-token', slowSendDeps);
  const p2 = await processTelegramUpdate(pairedStart2, 'dummy-token', slowSendDeps);
  assert.strictEqual(p1, true);
  assert.strictEqual(p2, false, 'Second /start sent in the exact same second must be coalesced into ONE welcome');
  assert.strictEqual(sentWelcomes.length, 4);

  // Single message containing two /start tokens (`/start\n/start`) still produces strictly 1 welcome message
  const combinedStart = {
    update_id: 990000022,
    message: { message_id: 22, date: 1700000110, chat: { id: 555000333, type: 'private' }, text: '/start\n/start' },
  };
  const p3 = await processTelegramUpdate(combinedStart, 'dummy-token', slowSendDeps);
  assert.strictEqual(p3, true, 'New manual /start sent later (>= 2s) must succeed cleanly');
  assert.strictEqual(sentWelcomes.length, 5);
});

test('PW Payroll English-Only Telegram Interface: zero Khmer across Welcome, Notification Summary, Full Salary Details, Confirm Salary, Confirmed Salary, buttons, and all popups/alerts', async () => {
  resetTelegramRuntimeMemoryForTests();
  const KHMER_REGEX = /[\u1780-\u17FF]/;

  const hrContactEnglish: HrContactSettings = {
    displayName: 'Chat HR',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  let record: PayrollRecord = {
    id: '2027-04_EMP990',
    payrollRecordId: '2027-04_EMP990',
    employeeId: 'EMP990',
    employeeName: 'Sophea Meng',
    position: 'Accountant',
    payrollMonth: '2027-04',
    telegramChatId: '991122334',
    netSalary: 742.5,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 800,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 25.5,
      [PAYROLL_KEYS.OVERTIME_PAY]: 20,
      [PAYROLL_KEYS.PERFORMANCE_BONUS]: 15,
      [PAYROLL_KEYS.RESERVE_FUND_DEDUCTION]: 5,
      [PAYROLL_KEYS.EQUIPMENT_DEDUCTION]: 4,
      [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 3,
      [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 2,
      [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
      [PAYROLL_KEYS.ADVANCE_SALARY]: 30,
      [PAYROLL_KEYS.SALARY_TAX]: 27.12,
      [PAYROLL_KEYS.ABA_ACCOUNT]: '00123456789',
      [PAYROLL_KEYS.ABA_NAME]: 'MENG SOPHEA',
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2027-04-25T00:00:00.000Z',
    updatedDate: '2027-04-25T00:00:00.000Z',
  };

  // 1. Welcome Message & Buttons use CMS displayName verbatim
  const welcomePlain = buildWelcomeMessage('991122334');
  const welcomeHtml = buildWelcomeMessageHtml('991122334');
  const welcomeKb = buildWelcomeInlineKeyboard('991122334', hrContactEnglish);
  assert.equal(KHMER_REGEX.test(welcomePlain), false);
  assert.equal(KHMER_REGEX.test(welcomeHtml), false);
  assert.strictEqual(welcomeKb.inline_keyboard[0][0].text, 'Copy ID');
  assert.strictEqual(welcomeKb.inline_keyboard[1][0].text, 'Chat HR');

  // 2. Notification Summary (pending & confirmed) & Buttons
  const summaryPending = formatTelegramSalaryNotification(record);
  const summaryConfirmed = formatTelegramSalaryNotification({ ...record, confirmationStatus: 'confirmed' });
  const summaryKbPending = buildSalaryInlineKeyboard(record.payrollRecordId, hrContactEnglish, false);
  const summaryKbConfirmed = buildSalaryInlineKeyboard(record.payrollRecordId, hrContactEnglish, true);
  assert.equal(KHMER_REGEX.test(summaryPending), false);
  assert.equal(KHMER_REGEX.test(summaryConfirmed), false);
  assert.ok(summaryConfirmed.includes('Status: Confirmed Salary'));
  assert.deepStrictEqual(
    summaryKbPending.inline_keyboard.flat().map((b) => b.text),
    ['Details', 'Confirm', 'Chat HR']
  );
  assert.deepStrictEqual(
    summaryKbConfirmed.inline_keyboard.flat().map((b) => b.text),
    ['Details', CONFIRMED_SALARY_BUTTON_TEXT, 'Chat HR']
  );

  // 3. Full Salary Details (pending & confirmed) & Buttons
  const detailsPending = formatTelegramSalaryDetails(record);
  const detailsConfirmed = formatTelegramSalaryDetails({ ...record, confirmationStatus: 'confirmed' });
  const detailKbPending = buildSalaryDetailInlineKeyboard(record.payrollRecordId, hrContactEnglish, false);
  const detailKbConfirmed = buildSalaryDetailInlineKeyboard(record.payrollRecordId, hrContactEnglish, true);
  assert.equal(KHMER_REGEX.test(detailsPending), false);
  assert.equal(KHMER_REGEX.test(detailsConfirmed), false);
  assert.ok(detailsPending.includes('Prime Way – Full Salary Details'));
  assert.ok(detailsConfirmed.includes('Status: Confirmed Salary'));
  assert.deepStrictEqual(
    detailKbPending.inline_keyboard.flat().map((b) => b.text),
    ['Confirm', 'Chat HR']
  );
  assert.deepStrictEqual(
    detailKbConfirmed.inline_keyboard.flat().map((b) => b.text),
    [CONFIRMED_SALARY_BUTTON_TEXT, 'Chat HR']
  );

  // 4. Confirm Salary Prompt & Buttons
  const confirmPrompt = buildCompactConfirmPromptText(record);
  const confirmKb = buildCompactConfirmPromptKeyboard(record.payrollRecordId, 400, true);
  assert.equal(KHMER_REGEX.test(confirmPrompt), false);
  assert.ok(confirmPrompt.includes('<b>Confirm Salary</b>'));
  assert.deepStrictEqual(
    confirmKb.inline_keyboard.flat().map((b) => b.text),
    ['Close', 'Confirm']
  );

  // 5. All live callback alerts/popups (Close, Final Confirm success, Confirmed Salary alert, Unauthorized alert, Expired token alert)
  const claimed = new Set<string>();
  const alerts: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const sent: Array<{ text: string; replyMarkup?: any }> = [];

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContactEnglish,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      if (recordId !== record.payrollRecordId) return { status: 'not_found' };
      if (chatId !== record.telegramChatId) return { status: 'unauthorized' };
      if (record.confirmationStatus === 'confirmed') return { status: 'already_confirmed', record: { ...record } };
      record = { ...record, confirmationStatus: 'confirmed', confirmedAt: '2027-04-26T00:00:00.000Z' };
      return { status: 'confirmed', record: { ...record } };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      alerts.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, _c, text, replyMarkup) => {
      sent.push({ text, replyMarkup });
      return { ok: true, result: { message_id: 8000 + sent.length } };
    },
    editMessageReplyMarkup: async () => ({ ok: true }),
    deleteMessage: async () => ({ ok: true }),
  };

  // Close confirmation popup
  await processTelegramUpdate(
    {
      update_id: 995000001,
      callback_query: {
        id: 'cb_en_close',
        from: { id: 991122334 },
        message: { message_id: 8001, chat: { id: 991122334 } },
        data: `cc:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );

  // Confirm salary successfully
  await processTelegramUpdate(
    {
      update_id: 995000002,
      callback_query: {
        id: 'cb_en_confirm_ok',
        from: { id: 991122334 },
        message: { message_id: 8002, chat: { id: 991122334 } },
        data: `cf:0:8000:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );

  // Click Confirmed Salary button (already confirmed alert)
  await processTelegramUpdate(
    {
      update_id: 995000003,
      callback_query: {
        id: 'cb_en_already',
        from: { id: 991122334 },
        message: { message_id: 8000, chat: { id: 991122334 } },
        data: `confirmed_done:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );

  // Expired confirmation token alert
  await processTelegramUpdate(
    {
      update_id: 995000004,
      callback_query: {
        id: 'cb_en_expired',
        from: { id: 991122334 },
        message: { message_id: 8002, chat: { id: 991122334 } },
        data: 'cft:nonexistent_token',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(alerts.find((a) => a.id === 'cb_en_close')?.text, 'Salary confirmation closed.');
  assert.strictEqual(alerts.find((a) => a.id === 'cb_en_confirm_ok')?.text, 'Salary confirmed successfully.');
  assert.strictEqual(alerts.find((a) => a.id === 'cb_en_already')?.text, 'This salary has already been confirmed.');
  assert.strictEqual(
    alerts.find((a) => a.id === 'cb_en_expired')?.text,
    'This confirmation request has expired. Please tap "Confirm" on your salary message again.'
  );

  for (const a of alerts) {
    assert.equal(KHMER_REGEX.test(a.text || ''), false, `Alert "${a.text}" must contain zero Khmer characters`);
  }
  for (const s of sent) {
    assert.equal(KHMER_REGEX.test(s.text), false, 'Sent Telegram message must contain zero Khmer characters');
    const btns = s.replyMarkup?.inline_keyboard?.flat() || [];
    for (const b of btns) {
      assert.equal(KHMER_REGEX.test(b.text || ''), false, `Button "${b.text}" must contain zero Khmer characters`);
    }
  }
});

test('Telegram Salary Confirmation Flow (English Only): Full Details -> Confirm Prompt -> Success -> Already Confirmed, Not Found, Failure, and Processing', async () => {
  resetTelegramRuntimeMemoryForTests();
  const KHMER_REGEX = /[\u1780-\u17FF]/;

  const hrContact: HrContactSettings = {
    displayName: 'Contact HR',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  let record: PayrollRecord = {
    id: '2027-05_EMP995',
    payrollRecordId: '2027-05_EMP995',
    employeeId: 'EMP995',
    employeeName: 'Bora Sok',
    position: 'Engineer',
    payrollMonth: '2027-05',
    telegramChatId: '882233445',
    netSalary: 1250,
    salaryFields: {
      [PAYROLL_KEYS.BASIC_SALARY]: 1250,
      [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
      [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
    },
    messageStatus: 'sent',
    confirmationStatus: 'pending',
    createdDate: '2027-05-25T00:00:00.000Z',
    updatedDate: '2027-05-25T00:00:00.000Z',
  };

  // Verify exact English formatters directly
  assert.strictEqual(
    buildCompactConfirmPromptText(record),
    [
      '<b>Confirm Salary</b>',
      '',
      'Are you sure you want to confirm your salary for 05-2027?',
      '',
      'Net Salary: $1,250.00',
      '',
      'Please confirm only after reviewing your salary details.',
    ].join('\n')
  );
  assert.strictEqual(
    buildConfirmSalarySuccessText(record),
    [
      '<b>Salary Confirmed Successfully</b>',
      '',
      'Your salary for 05-2027 has been successfully confirmed.',
      '',
      'Net Salary: $1,250.00',
      '',
      'Thank you!',
    ].join('\n')
  );

  const claimed = new Set<string>();
  const sent: Array<{ text: string; replyMarkup?: any; msgId: number }> = [];
  const alerts: Array<{ id: string; text?: string; showAlert?: boolean }> = [];
  const editedMarkups: Array<{ messageId: number; replyMarkup: any }> = [];
  const deletedMsgs: number[] = [];
  let confirmSaveCount = 0;
  let simulateFailure = false;
  let pauseConfirmResolve: (() => void) | null = null;
  let confirmStartedResolve: (() => void) | null = null;

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    getPayrollRecord: async (id) => (id === record.payrollRecordId ? { ...record } : null),
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      if (confirmStartedResolve) {
        confirmStartedResolve();
        confirmStartedResolve = null;
      }
      if (pauseConfirmResolve) {
        await new Promise<void>((resolve) => {
          const prev = pauseConfirmResolve!;
          pauseConfirmResolve = () => {
            prev();
            resolve();
          };
        });
      }
      if (simulateFailure) {
        throw new Error('Simulated Firestore write outage');
      }
      if (recordId !== record.payrollRecordId) return { status: 'not_found' };
      if (chatId !== record.telegramChatId) return { status: 'unauthorized' };
      if (record.confirmationStatus === 'confirmed') {
        return { status: 'already_confirmed', record: { ...record } };
      }
      confirmSaveCount += 1;
      record = { ...record, confirmationStatus: 'confirmed', confirmedAt: '2027-05-26T00:00:00.000Z' };
      return { status: 'confirmed', record: { ...record } };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      alerts.push({ id, text, showAlert });
      return { ok: true };
    },
    sendMessage: async (_t, _c, text, replyMarkup) => {
      const msgId = 9000 + sent.length + 1;
      sent.push({ text, replyMarkup, msgId });
      return { ok: true, result: { message_id: msgId } };
    },
    editMessageReplyMarkup: async (_t, _c, messageId, replyMarkup) => {
      editedMarkups.push({ messageId, replyMarkup });
      return { ok: true };
    },
    deleteMessage: async (_t, _c, messageId) => {
      deletedMsgs.push(messageId);
      return { ok: true };
    },
  };

  // Step 1: Open Full Salary Details
  const summaryKb = buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, false);
  await processTelegramUpdate(
    {
      update_id: 996000001,
      callback_query: {
        id: 'cb_s1_detail',
        from: { id: 882233445 },
        message: { message_id: 8900, chat: { id: 882233445 }, reply_markup: summaryKb },
        data: `detail:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sent.length, 1);
  assert.ok(sent[0].text.includes('Prime Way – Full Salary Details'));
  const detailMsgId = sent[0].msgId;
  const detailKb = sent[0].replyMarkup;

  // Step 2 & 3: Click Confirm on Full Salary Details -> exact English Confirmation Prompt
  await processTelegramUpdate(
    {
      update_id: 996000002,
      callback_query: {
        id: 'cb_s2_prompt',
        from: { id: 882233445 },
        message: { message_id: detailMsgId, chat: { id: 882233445 }, reply_markup: detailKb },
        data: `confirm:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(sent[1].text, buildCompactConfirmPromptText(record));
  const promptMsgId = sent[1].msgId;
  const finalConfirmData = sent[1].replyMarkup.inline_keyboard[0][1].callback_data;

  // Step 3b: Confirmation failure -> exact English failure alert & status remains pending
  simulateFailure = true;
  const failRes = await processTelegramUpdate(
    {
      update_id: 996000003,
      callback_query: {
        id: 'cb_s3_fail',
        from: { id: 882233445 },
        message: { message_id: promptMsgId, chat: { id: 882233445 } },
        data: finalConfirmData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(failRes, false);
  assert.strictEqual(record.confirmationStatus, 'pending');
  assert.deepStrictEqual(alerts.find((a) => a.id === 'cb_s3_fail'), {
    id: 'cb_s3_fail',
    text: TELEGRAM_CONFIRM_MESSAGES.CONFIRMATION_FAILED,
    showAlert: true,
  });
  simulateFailure = false;

  // Step 4 & 5: Confirm salary (with concurrent Confirm tap receiving Processing message) -> exact English Success message
  let releaseConfirm!: () => void;
  const confirmStarted = new Promise<void>((r) => {
    confirmStartedResolve = r;
  });
  pauseConfirmResolve = () => {};
  const holdPromise = new Promise<void>((r) => {
    releaseConfirm = r;
  });
  // Hook pauseConfirmResolve to wait on holdPromise
  const origConfirmAtomically = deps.confirmSalaryAtomically!;
  deps.confirmSalaryAtomically = async (p) => {
    if (confirmStartedResolve) {
      confirmStartedResolve();
      confirmStartedResolve = null;
    }
    await holdPromise;
    return origConfirmAtomically(p);
  };
  pauseConfirmResolve = null;

  const finalPromise = processTelegramUpdate(
    {
      update_id: 996000004,
      callback_query: {
        id: 'cb_s4_confirm',
        from: { id: 882233445 },
        message: { message_id: promptMsgId, chat: { id: 882233445 } },
        data: finalConfirmData,
      },
    },
    'dummy-token',
    deps
  );
  await confirmStarted;

  // While confirmation is actively processing, another tap on Confirm returns Processing message cleanly
  await processTelegramUpdate(
    {
      update_id: 996000005,
      callback_query: {
        id: 'cb_s4_processing',
        from: { id: 882233445 },
        message: { message_id: detailMsgId, chat: { id: 882233445 }, reply_markup: detailKb },
        data: `confirm:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.deepStrictEqual(alerts.find((a) => a.id === 'cb_s4_processing'), {
    id: 'cb_s4_processing',
    text: TELEGRAM_CONFIRM_MESSAGES.PROCESSING,
    showAlert: false,
  });

  releaseConfirm();
  const finalOk = await finalPromise;
  deps.confirmSalaryAtomically = origConfirmAtomically;

  assert.strictEqual(finalOk, true);
  assert.strictEqual(confirmSaveCount, 1);
  assert.strictEqual(record.confirmationStatus, 'confirmed');
  assert.strictEqual(sent.length, 2, 'No additional success confirmation message should be sent');
  assert.ok(deletedMsgs.includes(promptMsgId));
  assert.strictEqual(editedMarkups[editedMarkups.length - 1].messageId, detailMsgId);
  assert.strictEqual(editedMarkups[editedMarkups.length - 1].replyMarkup.inline_keyboard[0][0].text, CONFIRMED_SALARY_BUTTON_TEXT);

  // Step 6: Try clicking Confirm again -> exact English already-confirmed alert, no duplicate save or message
  await processTelegramUpdate(
    {
      update_id: 996000006,
      callback_query: {
        id: 'cb_s6_already',
        from: { id: 882233445 },
        message: { message_id: detailMsgId, chat: { id: 882233445 } },
        data: `confirm:${record.payrollRecordId}`,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(confirmSaveCount, 1);
  assert.strictEqual(sent.length, 2);
  assert.deepStrictEqual(alerts.find((a) => a.id === 'cb_s6_already'), {
    id: 'cb_s6_already',
    text: TELEGRAM_CONFIRM_MESSAGES.ALREADY_CONFIRMED,
    showAlert: true,
  });

  // Step 7: Record not found -> exact English not-found alert
  await processTelegramUpdate(
    {
      update_id: 996000007,
      callback_query: {
        id: 'cb_s7_not_found',
        from: { id: 882233445 },
        message: { message_id: detailMsgId, chat: { id: 882233445 } },
        data: 'confirm:2027-05_MISSING',
      },
    },
    'dummy-token',
    deps
  );
  assert.deepStrictEqual(alerts.find((a) => a.id === 'cb_s7_not_found'), {
    id: 'cb_s7_not_found',
    text: TELEGRAM_CONFIRM_MESSAGES.RECORD_NOT_FOUND,
    showAlert: true,
  });

  // Assert ZERO Khmer characters anywhere in the entire confirmation flow
  for (const s of sent) {
    assert.equal(KHMER_REGEX.test(s.text), false, `Message must contain zero Khmer: ${s.text}`);
  }
  for (const a of alerts) {
    assert.equal(KHMER_REGEX.test(a.text || ''), false, `Alert must contain zero Khmer: ${a.text}`);
  }
});

test('PW Payroll V2 Acceptance Suite: Summary deletion, synchronized ☑️ Confirmed Salary buttons, zero extra success message, edit-failure safety, and multi-month isolation', async () => {
  resetTelegramRuntimeMemoryForTests();

  const hrContact: HrContactSettings = {
    displayName: 'Contact HR',
    telegramUsername: '@primeway_hr_team',
    isEnabled: true,
  };

  const records = new Map<string, PayrollRecord>([
    [
      '2026-11_EMP_ACC',
      {
        id: '2026-11_EMP_ACC',
        payrollRecordId: '2026-11_EMP_ACC',
        employeeId: 'EMP_ACC',
        employeeName: 'Nita Sok',
        position: 'Specialist',
        payrollMonth: '2026-11',
        telegramChatId: '333444555',
        netSalary: 88,
        salaryFields: { [PAYROLL_KEYS.BASIC_SALARY]: 88 },
        messageStatus: 'sent',
        telegramMessageId: 4001,
        confirmationStatus: 'pending',
        createdDate: '2026-11-25T00:00:00.000Z',
        updatedDate: '2026-11-25T00:00:00.000Z',
      },
    ],
    [
      '2026-12_EMP_ACC',
      {
        id: '2026-12_EMP_ACC',
        payrollRecordId: '2026-12_EMP_ACC',
        employeeId: 'EMP_ACC',
        employeeName: 'Nita Sok',
        position: 'Specialist',
        payrollMonth: '2026-12',
        telegramChatId: '333444555',
        netSalary: 94,
        salaryFields: { [PAYROLL_KEYS.BASIC_SALARY]: 94 },
        messageStatus: 'sent',
        telegramMessageId: 4100,
        confirmationStatus: 'pending',
        createdDate: '2026-12-25T00:00:00.000Z',
        updatedDate: '2026-12-25T00:00:00.000Z',
      },
    ],
  ]);

  const confirmations = new Map<string, { confirmationId: string; payrollRecordId: string; confirmedAt: string }>();
  const claimed = new Set<string>();
  const sent: Array<{ chatId: string; text: string; replyMarkup?: any; messageId: number }> = [];
  const deleted: Array<{ chatId: string; messageId: number }> = [];
  const edited: Array<{ chatId: string; messageId: number; replyMarkup: any }> = [];
  const answers: Array<{ id: string; text?: string; showAlert?: boolean }> = [];

  let failDelete = false;
  let failEdit = false;
  let nextMsgId = 4200;

  const deps: TelegramUpdateDeps = {
    getHrContact: async () => hrContact,
    isUpdateProcessed: async (id) => claimed.has(String(id)),
    claimUpdateId: async (id) => {
      const k = String(id);
      if (claimed.has(k)) return false;
      claimed.add(k);
      return true;
    },
    getPayrollRecord: async (id) => {
      const r = records.get(id);
      return r ? { ...r } : null;
    },
    confirmSalaryAtomically: async ({ recordId, chatId }) => {
      const rec = records.get(recordId);
      if (!rec) return { status: 'not_found' };
      if (rec.telegramChatId !== chatId) return { status: 'unauthorized' };
      const confKey = `conf_${recordId}`;
      if (rec.confirmationStatus === 'confirmed' || confirmations.has(confKey)) {
        return { status: 'already_confirmed', record: { ...rec } };
      }
      const now = '2026-12-26T08:00:00.000Z';
      const updated: PayrollRecord = {
        ...rec,
        confirmationStatus: 'confirmed',
        confirmedAt: now,
        confirmedByChatId: chatId,
      };
      records.set(recordId, updated);
      confirmations.set(confKey, { confirmationId: confKey, payrollRecordId: recordId, confirmedAt: now });
      return { status: 'confirmed', record: updated };
    },
    sendMessage: async (_t, chatId, text, replyMarkup) => {
      const messageId = ++nextMsgId;
      sent.push({ chatId, text, replyMarkup, messageId });
      return { ok: true, result: { message_id: messageId } };
    },
    deleteMessage: async (_t, chatId, messageId) => {
      if (failDelete) {
        return { ok: false, error_code: 400, description: "Bad Request: message can't be deleted" };
      }
      deleted.push({ chatId, messageId });
      return { ok: true };
    },
    editMessageReplyMarkup: async (_t, chatId, messageId, replyMarkup) => {
      if (failEdit) {
        return { ok: false, error_code: 400, description: 'Bad Request: message is not editable' };
      }
      edited.push({ chatId, messageId, replyMarkup });
      return { ok: true };
    },
    answerCallback: async (_t, id, text, showAlert) => {
      answers.push({ id, text, showAlert });
      return { ok: true };
    },
  };

  // Scenario A: Both Summary (4100) and Details (4201) exist when deleteMessage fails -> confirming synchronizes BOTH buttons
  failDelete = true;
  const decSummaryKb = buildSalaryInlineKeyboard('2026-12_EMP_ACC', hrContact, false);
  await processTelegramUpdate(
    {
      update_id: 998000001,
      callback_query: {
        id: 'cb_acc_det_keep',
        from: { id: 333444555 },
        message: { message_id: 4100, chat: { id: 333444555 }, reply_markup: decSummaryKb },
        data: 'detail:2026-12_EMP_ACC',
      },
    },
    'dummy-token',
    deps
  );
  failDelete = false;
  assert.strictEqual(deleted.length, 0, 'Summary 4100 remained when delete failed');
  const decDetailsMsg = sent[0];
  assert.ok(decDetailsMsg.text.includes('<b>Net Salary: $94.00</b>'));

  // Confirm from Full Details (4201)
  await processTelegramUpdate(
    {
      update_id: 998000002,
      callback_query: {
        id: 'cb_acc_confirm_prompt',
        from: { id: 333444555 },
        message: { message_id: decDetailsMsg.messageId, chat: { id: 333444555 }, reply_markup: decDetailsMsg.replyMarkup },
        data: 'confirm:2026-12_EMP_ACC',
      },
    },
    'dummy-token',
    deps
  );
  const decFinalData = sent[1].replyMarkup.inline_keyboard[0][1].callback_data;
  await processTelegramUpdate(
    {
      update_id: 998000003,
      callback_query: {
        id: 'cb_acc_confirm_final',
        from: { id: 333444555 },
        message: { message_id: sent[1].messageId, chat: { id: 333444555 } },
        data: decFinalData,
      },
    },
    'dummy-token',
    deps
  );

  // Verify zero extra success message sent, Summary (4100) AND Details (4201) BOTH updated to ☑️ Confirmed Salary, other month untouched
  assert.strictEqual(sent.some((m) => m.text.includes('Salary Confirmed Successfully')), false, 'Must NEVER send Salary Confirmed Successfully');
  assert.strictEqual(confirmations.size, 1, 'Strictly one confirmation record in store');
  assert.deepStrictEqual(
    edited.find((e) => e.messageId === 4100)?.replyMarkup.inline_keyboard[0][1],
    { text: CONFIRMED_SALARY_BUTTON_TEXT, callback_data: 'confirmed_done:2026-12_EMP_ACC' }
  );
  assert.deepStrictEqual(
    edited.find((e) => e.messageId === decDetailsMsg.messageId)?.replyMarkup.inline_keyboard[0][0],
    { text: CONFIRMED_SALARY_BUTTON_TEXT, callback_data: 'confirmed_done:2026-12_EMP_ACC' }
  );
  assert.strictEqual(records.get('2026-11_EMP_ACC')?.confirmationStatus, 'pending', 'Other payroll month must remain untouched');
  assert.strictEqual(deleted.some((d) => d.messageId === 4001), false, 'Other payroll month message must remain untouched');

  // Scenario B: Clicking ☑️ Confirmed Salary again triggers zero actions, zero records, zero messages, zero edits
  const sentBeforeRepeat = sent.length;
  const editedBeforeRepeat = edited.length;
  await processTelegramUpdate(
    {
      update_id: 998000004,
      callback_query: {
        id: 'cb_acc_repeat_done',
        from: { id: 333444555 },
        message: { message_id: decDetailsMsg.messageId, chat: { id: 333444555 } },
        data: 'confirmed_done:2026-12_EMP_ACC',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(confirmations.size, 1);
  assert.strictEqual(sent.length, sentBeforeRepeat);
  assert.strictEqual(edited.length, editedBeforeRepeat);
  assert.strictEqual(answers.find((a) => a.id === 'cb_acc_repeat_done')?.text, TELEGRAM_CONFIRM_MESSAGES.ALREADY_CONFIRMED);

  // Scenario C: Other month (2026-11_EMP_ACC) confirms when editMessageReplyMarkup fails -> still only 1 confirmation record, repeat click cannot confirm again
  failEdit = true;
  await processTelegramUpdate(
    {
      update_id: 998000005,
      callback_query: {
        id: 'cb_acc_nov_prompt',
        from: { id: 333444555 },
        message: {
          message_id: 4001,
          chat: { id: 333444555 },
          reply_markup: buildSalaryInlineKeyboard('2026-11_EMP_ACC', hrContact, false),
        },
        data: 'confirm:2026-11_EMP_ACC',
      },
    },
    'dummy-token',
    deps
  );
  const novFinalData = sent[sent.length - 1].replyMarkup.inline_keyboard[0][1].callback_data;
  await processTelegramUpdate(
    {
      update_id: 998000006,
      callback_query: {
        id: 'cb_acc_nov_final',
        from: { id: 333444555 },
        message: { message_id: sent[sent.length - 1].messageId, chat: { id: 333444555 } },
        data: novFinalData,
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(records.get('2026-11_EMP_ACC')?.confirmationStatus, 'confirmed');
  assert.strictEqual(confirmations.size, 2, 'Exactly one confirmation record per confirmed month');

  // Even though Telegram button edit failed, clicking Confirm on 4001 again checks stored record and blocks duplicate confirmation
  await processTelegramUpdate(
    {
      update_id: 998000007,
      callback_query: {
        id: 'cb_acc_nov_retry_after_edit_fail',
        from: { id: 333444555 },
        message: { message_id: 4001, chat: { id: 333444555 } },
        data: 'confirm:2026-11_EMP_ACC',
      },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(confirmations.size, 2, 'Failed Telegram edit must never cause a second confirmation record');
  assert.strictEqual(
    answers.find((a) => a.id === 'cb_acc_nov_retry_after_edit_fail')?.text,
    TELEGRAM_CONFIRM_MESSAGES.ALREADY_CONFIRMED
  );
});
