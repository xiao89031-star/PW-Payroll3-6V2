import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import {
  buildSharedContactButton,
  buildWelcomeInlineKeyboard,
  buildSalaryInlineKeyboard,
  buildSalaryDetailInlineKeyboard,
} from './telegramHelpers';
import { processTelegramUpdate, resetTelegramRuntimeMemoryForTests } from '../../server';
import { getDefaultPermissionsForRole } from '../services/db';
import { HrContactSettings, PayrollRecord } from '../types';

test('Role defaults include tax_settings only for superadmin by default', () => {
  assert.ok(getDefaultPermissionsForRole('superadmin').includes('tax_settings'));
  assert.ok(!getDefaultPermissionsForRole('hr_manager').includes('tax_settings'));
  assert.ok(!getDefaultPermissionsForRole('viewer').includes('tax_settings'));
});

test('Telegram contact buttons dynamically mirror CMS Contact Display Name and hide when disabled', async () => {
  resetTelegramRuntimeMemoryForTests();

  // Ensure production helper does not hardcode 'Contact HR'
  const helpersSource = fs.readFileSync(
    path.join(process.cwd(), 'src/utils/telegramHelpers.ts'),
    'utf-8'
  );
  assert.equal(
    helpersSource.includes("'Contact HR'"),
    false,
    'telegramHelpers.ts must not contain hardcoded Contact HR fallback strings'
  );

  const chatHrConfig: HrContactSettings = {
    displayName: 'Chat HR',
    telegramUsername: '@pw_payroll_hr',
    description: 'HR Support Desk',
    isEnabled: true,
  };

  // 1. Verify 'Chat HR' across /start Welcome, Notification Summary, and Full Salary Details
  const welcomeKb1 = buildWelcomeInlineKeyboard('542109876', chatHrConfig);
  const summaryKb1 = buildSalaryInlineKeyboard('2026-12_EMP01', chatHrConfig, false);
  const summaryConfirmedKb1 = buildSalaryInlineKeyboard('2026-12_EMP01', chatHrConfig, true);
  const detailKb1 = buildSalaryDetailInlineKeyboard('2026-12_EMP01', chatHrConfig, false);
  const detailConfirmedKb1 = buildSalaryDetailInlineKeyboard('2026-12_EMP01', chatHrConfig, true);

  for (const kb of [welcomeKb1, summaryKb1, summaryConfirmedKb1, detailKb1, detailConfirmedKb1]) {
    const contactRow = kb.inline_keyboard[kb.inline_keyboard.length - 1];
    assert.deepStrictEqual(contactRow, [{ text: 'Chat HR', url: 'https://t.me/pw_payroll_hr' }]);
  }

  // 2. Verify live label update to 'Contact Support' propagates everywhere including /start, Details, and Report Problem
  let activeContact: HrContactSettings | null = {
    displayName: 'Contact Support',
    telegramUsername: '@pw_support_team',
    isEnabled: true,
  };

  const sampleRecord: PayrollRecord = {
    id: '2026-12_EMP01',
    payrollRecordId: '2026-12_EMP01',
    employeeId: 'EMP01',
    payrollMonth: '2026-12',
    employeeName: 'Sokha Vann',
    position: 'Accountant',
    telegramChatId: '542109876',
    netSalary: 950,
    salaryFields: {},
    messageStatus: 'sent',
    telegramMessageId: 201,
    confirmationStatus: 'pending',
    createdDate: '2026-12-01T00:00:00.000Z',
    updatedDate: '2026-12-01T00:00:00.000Z',
  };

  const sentMessages: Array<{ chatId: string; text: string; replyMarkup: any }> = [];
  const deps = {
    getHrContact: async () => activeContact,
    isUpdateProcessed: async () => false,
    claimUpdateId: async () => true,
    getPayrollRecord: async () => sampleRecord,
    getEmployee: async () => null,
    answerCallback: async () => ({ ok: true }),
    deleteMessage: async () => ({ ok: true }),
    sendMessage: async (_t: string, chatId: string, text: string, replyMarkup: any) => {
      sentMessages.push({ chatId, text, replyMarkup });
      return { ok: true, result: { message_id: 300 + sentMessages.length } };
    },
  };

  await processTelegramUpdate(
    {
      update_id: 980001,
      message: { message_id: 1, chat: { id: 542109876, type: 'private' }, text: '/start' },
    },
    'dummy-token',
    deps
  );

  await processTelegramUpdate(
    {
      update_id: 980002,
      callback_query: {
        id: 'cb_det_cfg',
        from: { id: 542109876 },
        message: { message_id: 201, chat: { id: 542109876 } },
        data: 'detail:2026-12_EMP01',
      },
    },
    'dummy-token',
    deps
  );

  await processTelegramUpdate(
    {
      update_id: 980003,
      callback_query: {
        id: 'cb_rep_cfg',
        from: { id: 542109876 },
        message: { message_id: 201, chat: { id: 542109876 } },
        data: 'report_problem:2026-12_EMP01',
      },
    },
    'dummy-token',
    deps
  );

  assert.strictEqual(sentMessages.length, 3);
  for (const sent of sentMessages) {
    const lastRow = sent.replyMarkup.inline_keyboard[sent.replyMarkup.inline_keyboard.length - 1];
    assert.deepStrictEqual(lastRow, [
      { text: 'Contact Support', url: 'https://t.me/pw_support_team' },
    ]);
  }

  // 3. Disabled contact hides contact buttons & emits no URL across all builders & updates
  activeContact = { ...activeContact, isEnabled: false };
  assert.strictEqual(buildSharedContactButton(activeContact), null);
  assert.strictEqual(buildWelcomeInlineKeyboard('542109876', activeContact).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryInlineKeyboard('2026-12_EMP01', activeContact, false).inline_keyboard.length, 1);
  assert.strictEqual(buildSalaryDetailInlineKeyboard('2026-12_EMP01', activeContact, false).inline_keyboard.length, 1);

  sentMessages.length = 0;
  await processTelegramUpdate(
    {
      update_id: 980004,
      message: { message_id: 2, chat: { id: 542109876, type: 'private' }, text: '/start' },
    },
    'dummy-token',
    deps
  );
  assert.strictEqual(sentMessages[0].replyMarkup.inline_keyboard.length, 1);
});
