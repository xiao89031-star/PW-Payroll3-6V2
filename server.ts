import express, { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import dotenv from 'dotenv';
import { STANDARD_SALARY_COLUMNS, getTelegramBindingStatus } from './src/utils/excelParser';
import {
  isValidTelegramMessageId,
  isPayrollRecordConfirmedDelivered,
  getEffectiveMessageStatus,
  evaluateSendEligibility,
} from './src/utils/payrollDelivery';
import {
  escapeTelegramHtml,
  cleanTelegramUsername,
  buildSharedContactButton,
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
  getUtf8ByteLength,
  sanitizeTelegramLog,
  formatTelegramPayrollMonth,
  formatTelegramSalaryNotification,
  formatTelegramSalaryDetails,
} from './src/utils/telegramHelpers';
import {
  resolveCmsAccessUrl,
  buildAdminLoginUrl,
  deriveSharedAiStudioUrl,
  validatePublicCmsUrlInput,
  classifyCmsUrlProbeResult,
  isPublicAiStudioShareUrl,
  CmsUrlProbeResult,
} from './src/utils/cmsUrl';
import {
  CALCULATED_READONLY_KEYS,
  PROFILE_READONLY_KEYS,
  buildPayrollAuditDiff,
  calculatePayrollBreakdown,
  sanitizeCustomSalaryItems,
  sanitizeOvertimeRecords,
} from './src/utils/payrollCalculator';
import {
  normalizePayrollTaxSettings,
  sanitizePayrollTaxSnapshot,
  validatePayrollTaxSettings,
} from './src/utils/payrollTaxEngine';
import {
  PayrollRecord,
  PayrollTaxSettings,
  Employee,
  HrContactSettings,
  TelegramSettings,
  AdminRoleValue,
  RoleDefinition,
  AnnualLeavePolicy,
  EmployeeLeaveBalance,
  LeavePolicyChangeLog,
  LeaveRequest,
  LeaveBalanceTransaction,
  LeaveExpirationRun,
  LeaveType,
} from './src/types';
import {
  isSystemRoleId,
  normalizeRoleId,
  sanitizeRolePermissions,
  slugifyRoleName,
} from './src/utils/rbac';
import {
  aggregateEmployeeLeaveDaysForMonth,
  buildLeaveExpirationPreview,
  buildLeaveMigrationPreview,
  calculateAnnualLeaveEntitlement,
  daysBetweenInclusive,
  evaluateLeaveRequestBalance,
  getAffectedPayrollMonths,
  getNextLeaveYearPeriod,
  parseIsoDateParts,
  resolveLeaveYearPeriod,
  roundToTwoDecimals,
} from './src/utils/leaveCalculator';
import {
  verifyAdminToken,
  hasTaxSettingsPermission,
  getAllRolesFromFirestore,
  saveRoleDefinitionToFirestore,
  deleteRoleDefinitionFromFirestore,
  getPayrollTaxSettingsFromFirestore,
  savePayrollTaxSettingsToFirestore,
  getPayrollRecordFromFirestore,
  getPayrollRecordsByMonthFromFirestore,
  getAllPayrollRecordsFromFirestore,
  savePayrollRecordToFirestore,
  createPayrollRecordIfNotExistsInFirestore,
  syncPayrollMonthTotalsInFirestore,
  updateDeliveryStatusInFirestore,
  readServerRecordsCache,
  readServerConfirmationsCache,
  writeServerRecordsCache,
  confirmPayrollRecordAtomically,
  AtomicConfirmResult,
  getEmployeesFromFirestore,
  saveEmployeeToFirestore,
  readServerEmployeesCache,
  writeServerEmployeesCache,
  getTelegramSettingsFromFirestore,
  saveBotTokenSettingsToFirestore,
  saveHrContactToFirestore,
  savePublicCmsUrlToFirestore,
  isTelegramUpdateProcessedInFirestore,
  claimTelegramUpdateIdInFirestore,
  saveAuditLogToFirestore,
  saveMessageLogToFirestore,
  withLeaveLock,
  getLeavePoliciesFromServer,
  saveLeavePolicyToServer,
  getLeaveBalancesFromServer,
  saveLeaveBalanceToServer,
  getLeavePolicyChangeLogsFromServer,
  saveLeavePolicyChangeLogToServer,
  getLeaveRequestsFromServer,
  saveLeaveRequestToServer,
  getLeaveTransactionsFromServer,
  saveLeaveTransactionToServer,
  getLeaveExpirationRunsFromServer,
  saveLeaveExpirationRunToServer,
} from './src/services/serverFirestore';

export {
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
};

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const ALLOWED_STATIC_CORS_ORIGINS = new Set<string>([
  'https://pwpayroll.web.app',
  'https://pwpayroll.firebaseapp.com',
  'https://gen-lang-client-0566822470.web.app',
  'https://gen-lang-client-0566822470.firebaseapp.com',
  'https://xiao89031-star.github.io',
]);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    const extraAllowed = (process.env.ALLOWED_CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (ALLOWED_STATIC_CORS_ORIGINS.has(origin) || extraAllowed.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Firebase-Id-Token');
    }
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
});

app.use(express.json({ limit: '10mb' }));

/**
 * Authenticates HR Admin requests strictly using verified Firebase ID tokens
 * and Firestore /admins role verification. Never trusts client-supplied email fields.
 */
async function authenticateAdminRequest(req: Request): Promise<{
  uid: string;
  email: string;
  role: AdminRoleValue | null;
  permissions: string[];
  isReadOnly: boolean;
  idToken?: string;
  isAuthorized: boolean;
  reason?: string;
}> {
  const customTokenHeader = req.headers['x-firebase-id-token'];
  const customToken = Array.isArray(customTokenHeader)
    ? customTokenHeader[0]?.trim()
    : typeof customTokenHeader === 'string'
    ? customTokenHeader.trim()
    : '';
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';

  const candidates: string[] = [];
  if (customToken) candidates.push(customToken);
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer && bearer !== customToken) candidates.push(authHeader);
  }

  if (candidates.length === 0) {
    return {
      uid: '',
      email: '',
      role: null,
      permissions: [],
      isReadOnly: false,
      isAuthorized: false,
      reason: 'Missing Firebase authentication token header.',
    };
  }

  let lastReason = 'Invalid or expired Firebase ID token.';
  for (const candidate of candidates) {
    try {
      const authResult = await verifyAdminToken(candidate);
      return {
        uid: authResult.uid,
        email: authResult.email,
        role: authResult.role,
        permissions: authResult.permissions,
        isReadOnly: authResult.isReadOnly,
        idToken: authResult.idToken,
        isAuthorized: authResult.isAuthorized,
      };
    } catch (err: any) {
      lastReason = sanitizeTelegramLog(err) || lastReason;
      console.warn('[Auth] Token verification rejected:', lastReason);
    }
  }

  return {
    uid: '',
    email: '',
    role: null,
    permissions: [],
    isReadOnly: false,
    isAuthorized: false,
    reason: lastReason,
  };
}

// In-memory tracker for active delivery keys to prevent concurrent double-sends
// Format: `${payrollMonth}_${employeeId}_salary_notification`
const activeDeliveries = new Set<string>();

// In-memory atomic trackers for Telegram update_id, callback_query.id, and /start deduplication
const inFlightTelegramUpdates = new Set<string>();
const inMemoryClaimedUpdateIds = new Set<string>();
const inFlightCallbackQueryIds = new Set<string>();
const processedCallbackQueryIds = new Set<string>();
const inFlightStartChatIds = new Set<string>();
const processedStartMessageKeys = new Set<string>();
const lastProcessedStartByChat = new Map<string, { telegramDate: number }>();
const inFlightConfirmRecordIds = new Set<string>();

function normalizeTelegramUpdateId(updateId: unknown): string | null {
  if (updateId === undefined || updateId === null) return null;
  const key = String(updateId).trim();
  if (!key || key === '0' || key === 'undefined' || key === 'null') return null;
  return key;
}

// Timestamp of the most recent webhook update received (to enforce mutual exclusivity with polling)
let lastWebhookReceivedTime = 0;
let cachedWebhookActive: boolean | null = null;
let lastCheckedWebhookTime = 0;

// Track pending disputes awaiting employee text explanation
// Key: chatId, Value: { recordId, monthId, employeeId }
const pendingDisputes: Record<string, { recordId: string; monthId: string; employeeId: string }> = {};

// Fallback map for compact confirmation prompt tokens when payrollRecordId exceeds Telegram's 64-byte callback_data limit
const pendingConfirmPrompts = new Map<
  string,
  { recordId: string; origMsgId?: number; hasDetailBtn: boolean; chatId: string }
>();

// Tracks original Notification Summary messages (`${chatId}:${messageId}`) that were deleted or cleared
// after viewing Full Salary Details so no subsequent handler can ever edit or restore them.
const clearedSummaryMessageKeys = new Set<string>();

interface TrackedSalaryMessages {
  chatId: string;
  summaryMessageIds: Set<number>;
  detailMessageIds: Set<number>;
  deletedSummaryMessageIds: Set<number>;
}

const isTestRuntime =
  process.env.NODE_ENV === 'test' ||
  Boolean(process.env.NODE_TEST_CONTEXT) ||
  process.execArgv.includes('--test') ||
  process.argv.some((arg) => /\.test\.(ts|js|mjs|cjs)$/i.test(arg));

const TELEGRAM_MESSAGE_TRACKS_FILE = path.join(process.cwd(), '.data', 'telegram_message_tracks.json');
const trackedSalaryMessagesByRecordId = new Map<string, TrackedSalaryMessages>();
let trackedSalaryMessagesLoaded = false;

function ensureTrackedSalaryMessagesLoaded(): void {
  if (trackedSalaryMessagesLoaded || isTestRuntime) return;
  trackedSalaryMessagesLoaded = true;
  try {
    if (!fs.existsSync(TELEGRAM_MESSAGE_TRACKS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(TELEGRAM_MESSAGE_TRACKS_FILE, 'utf-8'));
    if (!raw || typeof raw !== 'object') return;
    for (const [recordId, entry] of Object.entries<any>(raw)) {
      if (!entry || typeof entry !== 'object' || !entry.chatId) continue;
      const chatId = String(entry.chatId).trim();
      const summaryMessageIds = new Set<number>(
        Array.isArray(entry.summaryMessageIds) ? entry.summaryMessageIds.filter(isValidTelegramMessageId) : []
      );
      const detailMessageIds = new Set<number>(
        Array.isArray(entry.detailMessageIds) ? entry.detailMessageIds.filter(isValidTelegramMessageId) : []
      );
      const deletedSummaryMessageIds = new Set<number>(
        Array.isArray(entry.deletedSummaryMessageIds)
          ? entry.deletedSummaryMessageIds.filter(isValidTelegramMessageId)
          : []
      );
      for (const delId of deletedSummaryMessageIds) {
        clearedSummaryMessageKeys.add(`${chatId}:${delId}`);
        summaryMessageIds.delete(delId);
      }
      trackedSalaryMessagesByRecordId.set(recordId, {
        chatId,
        summaryMessageIds,
        detailMessageIds,
        deletedSummaryMessageIds,
      });
    }
  } catch (err) {
    console.warn('[Telegram] Could not load tracked salary message IDs:', sanitizeTelegramLog(err));
  }
}

function persistTrackedSalaryMessages(): void {
  if (isTestRuntime) return;
  try {
    const dir = path.dirname(TELEGRAM_MESSAGE_TRACKS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const entries = Array.from(trackedSalaryMessagesByRecordId.entries()).slice(-500);
    const serializable: Record<string, any> = {};
    for (const [recordId, entry] of entries) {
      serializable[recordId] = {
        chatId: entry.chatId,
        summaryMessageIds: Array.from(entry.summaryMessageIds),
        detailMessageIds: Array.from(entry.detailMessageIds),
        deletedSummaryMessageIds: Array.from(entry.deletedSummaryMessageIds),
      };
    }
    fs.writeFileSync(TELEGRAM_MESSAGE_TRACKS_FILE, JSON.stringify(serializable, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Telegram] Could not persist tracked salary message IDs:', sanitizeTelegramLog(err));
  }
}

function getOrCreateTrackedSalaryMessages(recordId: string, chatId: string): TrackedSalaryMessages {
  ensureTrackedSalaryMessagesLoaded();
  const cleanRecordId = String(recordId || '').trim();
  const cleanChatId = String(chatId || '').trim();
  const existing = trackedSalaryMessagesByRecordId.get(cleanRecordId);
  if (existing && existing.chatId === cleanChatId) {
    return existing;
  }
  const fresh: TrackedSalaryMessages = {
    chatId: cleanChatId,
    summaryMessageIds: new Set<number>(),
    detailMessageIds: new Set<number>(),
    deletedSummaryMessageIds: new Set<number>(),
  };
  trackedSalaryMessagesByRecordId.set(cleanRecordId, fresh);
  return fresh;
}

function trackSalaryMessage(
  recordId: string,
  chatId: string,
  kind: 'summary' | 'detail',
  messageId?: number | null
): void {
  const numericId = Math.trunc(Number(messageId));
  if (!recordId || !chatId || !isValidTelegramMessageId(numericId)) return;
  const entry = getOrCreateTrackedSalaryMessages(recordId, chatId);
  if (kind === 'summary') {
    if (
      !entry.deletedSummaryMessageIds.has(numericId) &&
      !clearedSummaryMessageKeys.has(`${entry.chatId}:${numericId}`)
    ) {
      entry.summaryMessageIds.add(numericId);
    }
  } else {
    entry.detailMessageIds.add(numericId);
  }
  persistTrackedSalaryMessages();
}

function markSummaryMessageDeleted(recordId: string, chatId: string, messageId: number): void {
  const numericId = Math.trunc(Number(messageId));
  if (!recordId || !chatId || !isValidTelegramMessageId(numericId)) return;
  const entry = getOrCreateTrackedSalaryMessages(recordId, chatId);
  entry.deletedSummaryMessageIds.add(numericId);
  entry.summaryMessageIds.delete(numericId);
  clearedSummaryMessageKeys.add(`${entry.chatId}:${numericId}`);
  persistTrackedSalaryMessages();
}

function isSummaryMessageDeleted(recordId: string, chatId: string, messageId: number): boolean {
  ensureTrackedSalaryMessagesLoaded();
  const cleanChatId = String(chatId || '').trim();
  const numericId = Math.trunc(Number(messageId));
  if (clearedSummaryMessageKeys.has(`${cleanChatId}:${numericId}`)) {
    return true;
  }
  const entry = trackedSalaryMessagesByRecordId.get(String(recordId || '').trim());
  return Boolean(entry && entry.chatId === cleanChatId && entry.deletedSummaryMessageIds.has(numericId));
}

function getExistingSalaryMessagesForSync(params: {
  recordId: string;
  chatId: string;
  record: PayrollRecord;
  parsedOrigMsgId?: number;
  parsedHasDetailBtn: boolean;
}): Array<{ messageId: number; kind: 'summary' | 'detail' }> {
  ensureTrackedSalaryMessagesLoaded();
  const { recordId, chatId, record, parsedOrigMsgId, parsedHasDetailBtn } = params;
  const cleanRecordId = String(recordId || '').trim();
  const cleanChatId = String(chatId || '').trim();
  const targetMap = new Map<number, 'summary' | 'detail'>();

  const tracked = trackedSalaryMessagesByRecordId.get(cleanRecordId);
  if (tracked && tracked.chatId === cleanChatId) {
    for (const summaryId of tracked.summaryMessageIds) {
      if (!isSummaryMessageDeleted(cleanRecordId, cleanChatId, summaryId)) {
        targetMap.set(summaryId, 'summary');
      }
    }
    for (const detailId of tracked.detailMessageIds) {
      targetMap.set(detailId, 'detail');
    }
  }

  const recordSummaryMsgId = Math.trunc(Number(record.telegramMessageId));
  if (
    (!tracked || tracked.chatId !== cleanChatId) &&
    (!parsedOrigMsgId || parsedHasDetailBtn) &&
    isValidTelegramMessageId(recordSummaryMsgId) &&
    String(record.telegramChatId || '').trim() === cleanChatId &&
    !isSummaryMessageDeleted(cleanRecordId, cleanChatId, recordSummaryMsgId) &&
    !targetMap.has(recordSummaryMsgId)
  ) {
    targetMap.set(recordSummaryMsgId, 'summary');
  }

  if (parsedOrigMsgId && isValidTelegramMessageId(parsedOrigMsgId)) {
    const cleanOrigMsgId = Math.trunc(Number(parsedOrigMsgId));
    if (parsedHasDetailBtn) {
      if (!isSummaryMessageDeleted(cleanRecordId, cleanChatId, cleanOrigMsgId)) {
        targetMap.set(cleanOrigMsgId, 'summary');
      }
    } else {
      targetMap.set(cleanOrigMsgId, 'detail');
    }
  }

  return Array.from(targetMap.entries()).map(([messageId, kind]) => ({ messageId, kind }));
}

function maskTelegramChatId(chatId: string | number | undefined | null): string {
  const raw = String(chatId ?? '').trim();
  if (!raw) return '(empty)';
  if (raw.length <= 4) return '***';
  return `${raw.slice(0, 2)}***${raw.slice(-2)}`;
}

// Local file persistence for Telegram bot token cache in Node.js (never stores hardcoded HR contact defaults)
const SETTINGS_FILE = path.join(__dirname, '.telegram_settings.json');

interface LocalTelegramSettings {
  botToken?: string;
  botUsername?: string;
  botName?: string;
  publicCmsUrl?: string;
  isActive?: boolean;
  hrContact?: HrContactSettings;
}

function readLocalSettingsFile(): Partial<LocalTelegramSettings> | null {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[Telegram] Could not read local settings cache:', sanitizeTelegramLog(err));
  }
  return null;
}

function writeLocalSettingsFile(data: Partial<LocalTelegramSettings>): void {
  try {
    const existing = readLocalSettingsFile() || {};
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ ...existing, ...data }, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Telegram] Could not write local settings cache:', sanitizeTelegramLog(err));
  }
}

// In-memory cache for Firestore telegramSettings/default (always reads fresh so HR Contact label updates apply immediately)
let cachedFirestoreTelegramSettings: TelegramSettings | null = null;
let cachedTelegramSettingsFetchedAt = 0;
const SETTINGS_CACHE_TTL_MS = 0;

function invalidateTelegramSettingsCache(): void {
  cachedFirestoreTelegramSettings = null;
  cachedTelegramSettingsFetchedAt = 0;
}

async function getCachedFirestoreTelegramSettings(idToken?: string): Promise<TelegramSettings | null> {
  const now = Date.now();
  if (
    !idToken &&
    SETTINGS_CACHE_TTL_MS > 0 &&
    cachedFirestoreTelegramSettings &&
    now - cachedTelegramSettingsFetchedAt < SETTINGS_CACHE_TTL_MS
  ) {
    return cachedFirestoreTelegramSettings;
  }

  const settings = await getTelegramSettingsFromFirestore(idToken);
  if (settings) {
    cachedFirestoreTelegramSettings = settings;
    cachedTelegramSettingsFetchedAt = now;
  }
  return settings;
}

/**
 * Resolves the single shared HR / Admin Contact configuration from Firestore first.
 * Never overwrites saved settings with hardcoded defaults or stale local fallback when Firestore doc exists.
 */
export async function getHrContactSettings(idToken?: string): Promise<HrContactSettings | null> {
  try {
    const fsSettings = await getCachedFirestoreTelegramSettings(idToken);
    if (fsSettings !== null) {
      return fsSettings.hrContact || null;
    }
  } catch (err) {
    console.warn('[Telegram] Could not read hrContact from Firestore:', sanitizeTelegramLog(err));
  }

  const local = readLocalSettingsFile();
  if (local?.hrContact) {
    return local.hrContact;
  }

  return null;
}

/**
 * Retrieves a single payroll record by its exact complete payrollRecordId.
 * Does not derive month from split('_')[0] to prevent truncation bugs.
 */
export async function getPayrollRecordByExactId(
  recordId: string,
  idToken?: string
): Promise<PayrollRecord | null> {
  if (!recordId) return null;

  const harmonize = (r: PayrollRecord): PayrollRecord => {
    const copy: PayrollRecord = { ...r };
    copy.position = copy.position || copy.department || 'N/A';
    copy.department = copy.department || copy.position || 'N/A';
    const docId = copy.payrollRecordId || copy.id || recordId;
    const confirmations = readServerConfirmationsCache();
    const existingConf = confirmations[`conf_${docId}`];
    if (existingConf?.status === 'confirmed' && copy.confirmationStatus !== 'confirmed') {
      copy.confirmationStatus = 'confirmed';
      copy.confirmedAt = copy.confirmedAt || existingConf.confirmedAt;
      copy.confirmedByChatId = copy.confirmedByChatId || existingConf.telegramChatId;
    }
    return copy;
  };

  // 1. Check in-memory/disk server records cache (highest reliability for Telegram callbacks)
  const cached = readServerRecordsCache();
  if (cached[recordId]) {
    return harmonize(cached[recordId]);
  }

  for (const r of Object.values(cached)) {
    if (r.payrollRecordId === recordId || r.id === recordId) {
      return harmonize(r);
    }
  }

  // 2. Query Firestore REST only when a verified admin ID token is available.
  // Never issue an unauthenticated GET against /payrollRecords/{id} (firestore.rules rejects with HTTP 403).
  if (idToken) {
    try {
      const fsRecord = await getPayrollRecordFromFirestore(recordId, idToken);
      if (fsRecord) {
        return harmonize(fsRecord);
      }
    } catch (err) {
      console.warn(`[getPayrollRecordByExactId] Firestore lookup warning for ${recordId}:`, err);
    }
  }

  return null;
}

/**
 * Resolves the active Telegram Bot Token from override, environment, Firestore settings, or local disk cache.
 */
async function resolveBotToken(overrideToken?: string, idToken?: string): Promise<string> {
  if (overrideToken && overrideToken.trim()) {
    return overrideToken.trim();
  }
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_BOT_TOKEN.trim()) {
    return process.env.TELEGRAM_BOT_TOKEN.trim();
  }
  try {
    const fsSettings = await getCachedFirestoreTelegramSettings(idToken);
    if (fsSettings?.botToken && fsSettings.botToken.trim()) {
      return fsSettings.botToken.trim();
    }
  } catch (err) {
    console.warn('[Telegram] Could not read bot token from Firestore settings:', sanitizeTelegramLog(err));
  }
  const localSettings = readLocalSettingsFile();
  if (localSettings?.botToken && localSettings.botToken.trim()) {
    return localSettings.botToken.trim();
  }
  return '';
}

export interface TelegramUpdateDeps {
  sendMessage?: typeof sendTelegramMessage;
  answerCallback?: typeof answerCallbackQuery;
  editMessageReplyMarkup?: typeof editTelegramMessageReplyMarkup;
  deleteMessage?: typeof deleteTelegramMessage;
  getHrContact?: () => Promise<HrContactSettings | null>;
  isUpdateProcessed?: (updateId: number | string) => Promise<boolean>;
  claimUpdateId?: (
    updateId: number | string,
    meta?: { chatId?: string; command?: string; messageId?: number }
  ) => Promise<boolean>;
  getPayrollRecord?: (recordId: string) => Promise<PayrollRecord | null>;
  getEmployee?: (employeeId: string) => Promise<Partial<Employee> | null>;
  confirmSalaryAtomically?: (params: {
    recordId: string;
    chatId: string;
    fallbackRecord?: PayrollRecord | null;
  }) => Promise<AtomicConfirmResult>;
  recordConfirmationFn?: (
    recordId: string,
    monthId: string,
    employeeId: string,
    chatId: string,
    adminEmail?: string
  ) => Promise<void>;
  recordDisputeFn?: (
    recordId: string,
    monthId: string,
    employeeId: string,
    chatId: string,
    remark: string,
    adminEmail?: string
  ) => Promise<void>;
}

/**
 * Handles incoming Telegram updates (via Webhook or polling).
 * Ensures atomic in-flight locking, persistent deduplication via Firestore,
 * and never marks an update as processed before its response message succeeds.
 */
export async function processTelegramUpdate(
  update: any,
  botToken: string,
  deps?: TelegramUpdateDeps
): Promise<boolean> {
  if (!update || typeof update !== 'object') return false;

  const updateId = update.update_id;
  const updateKey = updateId !== undefined && updateId !== null ? String(updateId).trim() : '';
  const hasValidUpdateId = updateKey.length > 0 && updateKey !== '0' && updateKey !== 'undefined' && updateKey !== 'null';

  const isUpdateProcessed = deps?.isUpdateProcessed ?? isTelegramUpdateProcessedInFirestore;

  // 1. Synchronous In-Flight Lock BEFORE any await to eliminate concurrent webhook/polling races
  if (hasValidUpdateId) {
    if (inFlightTelegramUpdates.has(updateKey)) {
      console.log(`[Telegram] Update ${updateKey} is already in-flight. Skipping duplicate concurrent execution.`);
      return false;
    }
    if (inMemoryClaimedUpdateIds.has(updateKey)) {
      console.log(`[Telegram] Duplicate update_id ${updateKey} skipped (in-memory cache).`);
      return false;
    }
    inFlightTelegramUpdates.add(updateKey);
  }

  try {
    if (hasValidUpdateId) {
      const alreadyProcessed = await isUpdateProcessed(updateId);
      if (alreadyProcessed) {
        inMemoryClaimedUpdateIds.add(updateKey);
        console.log(`[Telegram] Duplicate update_id ${updateKey} skipped (Firestore).`);
        return false;
      }
    }

    return await handleTelegramUpdateInternal(update, botToken, updateId, deps);
  } finally {
    if (hasValidUpdateId) {
      inFlightTelegramUpdates.delete(updateKey);
    }
  }
}

async function claimUpdateAfterSuccess(
  updateId: any,
  meta: { chatId?: string; command?: string; messageId?: number },
  claimFn: (updateId: number | string, meta?: { chatId?: string; command?: string; messageId?: number }) => Promise<boolean>
): Promise<void> {
  if (updateId === undefined || updateId === null) return;
  const updateKey = String(updateId).trim();
  if (!updateKey || updateKey === '0' || updateKey === 'undefined' || updateKey === 'null') return;

  await claimFn(updateId, meta);
  inMemoryClaimedUpdateIds.add(updateKey);
}

type SafeAnswerCallbackFn = (
  text?: string,
  showAlert?: boolean
) => Promise<{ ok: boolean; description?: string; error_code?: number } | undefined>;

type ClaimUpdateFn = (
  updateId: number | string,
  meta?: { chatId?: string; command?: string; messageId?: number }
) => Promise<boolean>;

/**
 * Isolated Button 1 Handler: Details.
 * Execution sequence:
 * 1. Guard against duplicate execution of the exact same callback_query.id in-flight or already delivered.
 * 2. Prepare Full Salary Details message (pure read/formatting, zero Telegram side effects).
 * 3. Atomically claim `update_id` in Firestore (/telegramUpdates/{updateId}) BEFORE calling Telegram sendMessage.
 *    If another worker/instance/retry already claimed this update_id, abort immediately without sending a duplicate.
 * 4. Send Full Salary Details once and verify Telegram returned ok=true AND a valid message_id.
 *    If delivery fails, keep the original Notification Summary message intact so the employee can manually click again.
 * 5. Only AFTER Full Salary Details succeeds, automatically delete the ORIGINAL Notification Summary message
 *    (callback_query.message.chat.id + callback_query.message.message_id) via Telegram deleteMessage.
 *    Never deletes any other payroll month or unrelated message.
 * 6. Retry once on transient failures; if deleted (or already gone), record deletion so later handlers never
 *    attempt to edit the deleted Summary. If deletion fails while Summary remains, keep it tracked so both
 *    Summary and Details Confirm buttons stay synchronized upon confirmation.
 * 7. Answer the Telegram callback query.
 * Has zero access to confirmation or dispute mutation helpers.
 */
async function handleSalaryDetailsCallback(params: {
  botToken: string;
  chatId: string;
  callbackQueryId?: string;
  cbMessage: any;
  record: PayrollRecord;
  hrContact: HrContactSettings | null;
  updateId?: any;
  safeAnswerCb: SafeAnswerCallbackFn;
  getEmployee: (employeeId: string) => Promise<Partial<Employee> | null>;
  sendMsg: typeof sendTelegramMessage;
  deleteMsg: typeof deleteTelegramMessage;
  claimUpdate: ClaimUpdateFn;
}): Promise<boolean> {
  const {
    botToken,
    chatId,
    callbackQueryId,
    cbMessage,
    record,
    hrContact,
    updateId,
    safeAnswerCb,
    getEmployee,
    sendMsg,
    deleteMsg,
    claimUpdate,
  } = params;

  const maskedChat = maskTelegramChatId(chatId);
  const cbKey = String(callbackQueryId || '').trim();

  // Defense-in-depth: prevent the exact same callback_query.id from executing twice in-process.
  // A new manual click on any available Summary message always receives a fresh callback_query.id and update_id.
  if (cbKey) {
    if (inFlightCallbackQueryIds.has(cbKey) || processedCallbackQueryIds.has(cbKey)) {
      console.log(
        `[Telegram] Skipping duplicate Details callback_query.id (chat=${maskedChat})`
      );
      return false;
    }
    inFlightCallbackQueryIds.add(cbKey);
  }

  try {
    const employeeProfile = await getEmployee(record.employeeId).catch(() => null);
    const detailsMsg = formatTelegramSalaryDetails(record, undefined, { employee: employeeProfile });
    const isConfirmed = record.confirmationStatus === 'confirmed';
    const keyboard = buildSalaryDetailInlineKeyboard(record.payrollRecordId, hrContact, isConfirmed);

    // Step C: Atomically claim update_id in Firestore BEFORE sending Full Salary Details.
    // Guarantees at-most-once delivery across concurrent requests, webhook retries, and multiple backend instances.
    const normalizedUpdateKey = normalizeTelegramUpdateId(updateId);
    if (normalizedUpdateKey) {
      const wonAtomicClaim = await claimUpdate(updateId, {
        chatId,
        command: 'detail',
      });
      inMemoryClaimedUpdateIds.add(normalizedUpdateKey);
      if (!wonAtomicClaim) {
        console.log(
          `[Telegram] Duplicate Details update_id ${normalizedUpdateKey} already claimed atomically; aborting before sendMessage (chat=${maskedChat})`
        );
        return false;
      }
    }

    // Step D & E: Send Full Salary Details first and confirm Telegram returned ok + valid message_id
    const sendRes = await sendMsg(botToken, chatId, detailsMsg, keyboard, 'HTML');
    const sentDetailsMsgId = Number(sendRes?.result?.message_id);
    const detailsDelivered = Boolean(sendRes?.ok && isValidTelegramMessageId(sentDetailsMsgId));

    if (!detailsDelivered) {
      console.error(
        `[Telegram] Full Salary Details delivery failed (chat=${maskedChat}, error_code=${sendRes?.error_code ?? 'unknown'}):`,
        sanitizeTelegramLog(sendRes?.description || 'Missing message_id in sendMessage response')
      );
      await safeAnswerCb('Unable to load salary details right now. Please try again.', true);
      return false;
    }

    if (cbKey) {
      processedCallbackQueryIds.add(cbKey);
    }

    trackSalaryMessage(record.payrollRecordId, chatId, 'detail', sentDetailsMsgId);

    // Step F & G: Only AFTER Full Salary Details succeeds, delete the ORIGINAL Notification Summary message
    const origChatId = String(cbMessage?.chat?.id ?? chatId).trim();
    const rawOrigMsgId = Number(cbMessage?.message_id);
    const origMsgId =
      Number.isInteger(rawOrigMsgId) && rawOrigMsgId > 0 ? rawOrigMsgId : undefined;

    if (!origChatId || !origMsgId) {
      console.error(
        `[Telegram] Cannot delete Notification Summary: missing original message reference (chat=${maskedChat}, details_message_id=${sentDetailsMsgId})`
      );
    } else if (origMsgId === sentDetailsMsgId) {
      console.error(
        `[Telegram] Refusing to call deleteMessage on newly sent details message_id=${sentDetailsMsgId} (chat=${maskedChat})`
      );
    } else {
      trackSalaryMessage(record.payrollRecordId, origChatId, 'summary', origMsgId);

      const attemptDeleteSummary = () =>
        deleteMsg(botToken, origChatId, origMsgId).catch((err) => ({
          ok: false as const,
          description: sanitizeTelegramLog(err),
          error_code: undefined as number | undefined,
        }));

      let deleteRes = await attemptDeleteSummary();
      // Retry once on transient network / 5xx / 429 failure (skip retry for permanent 4xx client errors)
      const isPermanentClientError =
        typeof deleteRes?.error_code === 'number' &&
        deleteRes.error_code >= 400 &&
        deleteRes.error_code < 500 &&
        deleteRes.error_code !== 429;
      if (!deleteRes?.ok && !isPermanentClientError) {
        await new Promise((r) => setTimeout(r, 250));
        deleteRes = await attemptDeleteSummary();
      }

      if (deleteRes?.ok || /message to delete not found/i.test(String(deleteRes?.description || ''))) {
        markSummaryMessageDeleted(record.payrollRecordId, origChatId, origMsgId);
        console.log(
          `[Telegram] Deleted Notification Summary after Full Salary Details delivery (chat=${maskTelegramChatId(origChatId)}, original_message_id=${origMsgId}, details_message_id=${sentDetailsMsgId}, status=ok)`
        );
      } else {
        console.error(
          `[Telegram] Failed to delete Notification Summary after Details delivery (chat=${maskTelegramChatId(origChatId)}, original_message_id=${origMsgId}, error_code=${deleteRes?.error_code ?? 'unknown'}):`,
          sanitizeTelegramLog(deleteRes?.description)
        );
      }
    }

    // Step H: Answer callback query cleanly (update_id was already atomically claimed before sendMessage)
    await safeAnswerCb();
    return true;
  } finally {
    if (cbKey) {
      inFlightCallbackQueryIds.delete(cbKey);
    }
  }
}

/**
 * Isolated /start Command Handler.
 * Execution sequence:
 * 1. Guard against duplicate execution of the exact same (chatId:message_id) or simultaneous
 *    in-flight /start burst for the same chatId (e.g. mobile double-send while welcome is in-flight).
 * 2. Prepare exact Khmer welcome message + Copy ID & Contact HR buttons (no chat history dependency).
 * 3. Atomically claim `update_id` in Firestore (/telegramUpdates/{updateId}) BEFORE calling sendMessage.
 *    Guarantees strictly ONE welcome message across concurrent requests, webhook retries, and multiple instances.
 * 4. Send the welcome message once.
 */
async function handleStartCommand(params: {
  botToken: string;
  chatId: string;
  messageId?: number;
  messageDate?: number;
  updateId?: any;
  getHrContact: () => Promise<HrContactSettings | null>;
  sendMsg: typeof sendTelegramMessage;
  claimUpdate: ClaimUpdateFn;
}): Promise<boolean> {
  const { botToken, chatId, messageId, messageDate, updateId, getHrContact, sendMsg, claimUpdate } = params;
  const maskedChat = maskTelegramChatId(chatId);
  const normalizedUpdateKey = normalizeTelegramUpdateId(updateId);
  const msgKey =
    Number.isInteger(Number(messageId)) && Number(messageId) > 0
      ? `${chatId}:${Math.trunc(Number(messageId))}`
      : '';
  const numericMsgDate =
    typeof messageDate === 'number' && Number.isFinite(messageDate) && messageDate > 0
      ? Math.trunc(messageDate)
      : null;

  // 1. Prevent duplicate processing of the exact same (chatId, message_id)
  if (msgKey && processedStartMessageKeys.has(msgKey)) {
    console.log(`[Telegram] Skipping duplicate /start message ${msgKey} (already processed).`);
    return false;
  }

  // 2. Coalesce paired /start messages sent together in the exact same second (e.g. mobile sending two /start at once)
  if (numericMsgDate !== null) {
    const prev = lastProcessedStartByChat.get(chatId);
    if (prev && Math.abs(numericMsgDate - prev.telegramDate) <= 1) {
      console.log(
        `[Telegram] Skipping paired same-second /start message for chat ${maskedChat} (update_id: ${normalizedUpdateKey ?? 'none'}).`
      );
      if (normalizedUpdateKey) {
        await claimUpdate(updateId, { chatId, command: '/start_burst_dedup' }).catch(() => false);
        inMemoryClaimedUpdateIds.add(normalizedUpdateKey);
      }
      if (msgKey) {
        processedStartMessageKeys.add(msgKey);
      }
      return false;
    }
  }

  // 3. Coalesce simultaneous concurrent /start burst for the same chatId while a welcome send is already in-flight
  if (inFlightStartChatIds.has(chatId)) {
    console.log(
      `[Telegram] Skipping concurrent in-flight /start burst for chat ${maskedChat} (update_id: ${normalizedUpdateKey ?? 'none'}).`
    );
    if (normalizedUpdateKey) {
      await claimUpdate(updateId, { chatId, command: '/start_coalesced' }).catch(() => false);
      inMemoryClaimedUpdateIds.add(normalizedUpdateKey);
    }
    return false;
  }

  inFlightStartChatIds.add(chatId);
  try {
    const hrContact = await getHrContact();
    const welcomeHtml = buildWelcomeMessageHtml(chatId);
    const welcomeKeyboard = buildWelcomeInlineKeyboard(chatId, hrContact);

    // 4. Atomically claim update_id in Firestore BEFORE sending welcome message.
    // Prevents duplicate welcome messages across multiple backend instances, polling overlap, or webhook retries.
    if (normalizedUpdateKey) {
      const wonAtomicClaim = await claimUpdate(updateId, {
        chatId,
        command: '/start',
      });
      inMemoryClaimedUpdateIds.add(normalizedUpdateKey);
      if (!wonAtomicClaim) {
        console.log(
          `[Telegram] Duplicate /start update_id ${normalizedUpdateKey} already claimed atomically; aborting before sendMessage (chat=${maskedChat})`
        );
        return false;
      }
    }

    // 5. Send exactly ONE Khmer welcome message with Copy ID & shared HR Contact buttons
    const sendRes = await sendMsg(botToken, chatId, welcomeHtml, welcomeKeyboard, 'HTML');
    if (sendRes.ok) {
      if (msgKey) {
        processedStartMessageKeys.add(msgKey);
      }
      if (numericMsgDate !== null) {
        lastProcessedStartByChat.set(chatId, { telegramDate: numericMsgDate });
      }
      console.log(
        `[Telegram] Delivered /start welcome message to chat ${maskedChat} (update_id: ${updateId}, msg_id: ${sendRes.result?.message_id})`
      );
      return true;
    }

    console.error(
      `[Telegram] Failed to send /start welcome message to chat ${maskedChat}: ${sanitizeTelegramLog(sendRes.description)} (code: ${sendRes.error_code})`
    );
    return false;
  } finally {
    inFlightStartChatIds.delete(chatId);
  }
}

/**
 * Isolated Button 2 Handler (Step 1): Confirm.
 * Only executes when the employee manually clicks Confirm.
 * Displays the compact English confirmation prompt ([Close] [Confirm]); does NOT confirm yet.
 */
async function handleSalaryConfirmPromptCallback(params: {
  botToken: string;
  chatId: string;
  record: PayrollRecord;
  cbMessage: any;
  updateId?: any;
  safeAnswerCb: SafeAnswerCallbackFn;
  sendMsg: typeof sendTelegramMessage;
  claimUpdate: ClaimUpdateFn;
}): Promise<boolean> {
  const { botToken, chatId, record, cbMessage, updateId, safeAnswerCb, sendMsg, claimUpdate } = params;

  if (record.confirmationStatus === 'confirmed') {
    await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.ALREADY_CONFIRMED, true);
    await claimUpdateAfterSuccess(updateId, { chatId, command: 'confirm_already' }, claimUpdate);
    return true;
  }

  if (inFlightConfirmRecordIds.has(record.payrollRecordId)) {
    await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.PROCESSING, false);
    return true;
  }

  const origMsgId = typeof cbMessage?.message_id === 'number' ? cbMessage.message_id : undefined;
  const origRows: Array<Array<{ callback_data?: string }>> | undefined =
    cbMessage?.reply_markup?.inline_keyboard;
  const hasDetailBtn = Array.isArray(origRows)
    ? origRows.some(
        (row) =>
          Array.isArray(row) &&
          row.some(
            (btn) =>
              typeof btn?.callback_data === 'string' &&
              (btn.callback_data.startsWith('detail:') || btn.callback_data.startsWith('view_details:'))
          )
      )
    : true;

  if (origMsgId && isValidTelegramMessageId(origMsgId)) {
    trackSalaryMessage(record.payrollRecordId, chatId, hasDetailBtn ? 'summary' : 'detail', origMsgId);
  }

  const confirmPromptMsg = buildCompactConfirmPromptText(record);
  let fallbackTokens: { confirmCallbackData?: string; cancelCallbackData?: string } | undefined;

  const directConfirm = `cf:${hasDetailBtn ? '1' : '0'}:${origMsgId || 0}:${record.payrollRecordId}`;
  const directCancel = `cc:${record.payrollRecordId}`;
  if (getUtf8ByteLength(directConfirm) > 64 || getUtf8ByteLength(directCancel) > 64) {
    const shortToken = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    pendingConfirmPrompts.set(shortToken, {
      recordId: record.payrollRecordId,
      origMsgId,
      hasDetailBtn,
      chatId,
    });
    fallbackTokens = {
      confirmCallbackData: `cft:${shortToken}`,
      cancelCallbackData: `cct:${shortToken}`,
    };
  }

  const confirmPromptKeyboard = buildCompactConfirmPromptKeyboard(
    record.payrollRecordId,
    origMsgId,
    hasDetailBtn,
    fallbackTokens
  );

  const promptRes = await sendMsg(botToken, chatId, confirmPromptMsg, confirmPromptKeyboard, 'HTML');
  if (promptRes.ok) {
    await safeAnswerCb();
    await claimUpdateAfterSuccess(
      updateId,
      { chatId, command: 'confirm_prompt', messageId: promptRes.result?.message_id },
      claimUpdate
    );
    return true;
  }
  console.error(`[Telegram] Failed to send confirm prompt to chat ${chatId}:`, sanitizeTelegramLog(promptRes.description));
  await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.CONFIRMATION_FAILED, true);
  return false;
}

/**
 * Isolated Cancel Handler: Close (cancels confirmation prompt).
 * Deletes the temporary confirmation prompt and keeps salary status pending.
 */
async function handleSalaryConfirmCancelCallback(params: {
  botToken: string;
  chatId: string;
  cbMessageId?: number;
  promptTokenToDelete: string | null;
  updateId?: any;
  safeAnswerCb: SafeAnswerCallbackFn;
  deleteMsg: typeof deleteTelegramMessage;
  claimUpdate: ClaimUpdateFn;
}): Promise<boolean> {
  const { botToken, chatId, cbMessageId, promptTokenToDelete, updateId, safeAnswerCb, deleteMsg, claimUpdate } = params;
  if (promptTokenToDelete) {
    pendingConfirmPrompts.delete(promptTokenToDelete);
  }
  await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.CLOSED_TOAST, false);
  if (cbMessageId) {
    await deleteMsg(botToken, chatId, cbMessageId).catch(() => {});
  }
  await claimUpdateAfterSuccess(updateId, { chatId, command: 'confirm_cancel' }, claimUpdate);
  return true;
}

/**
 * Isolated Button 2 Handler (Step 2): Final Confirm.
 * Atomically saves confirmation once, prevents duplicates, deletes temporary prompt,
 * and synchronizes existing Summary & Full Details message buttons to ☑️ Confirmed Salary
 * without sending any additional confirmation success message.
 */
async function handleSalaryConfirmFinalCallback(params: {
  botToken: string;
  chatId: string;
  record: PayrollRecord;
  hrContact: HrContactSettings | null;
  cbMessageId?: number;
  parsedOrigMsgId?: number;
  parsedHasDetailBtn: boolean;
  promptTokenToDelete: string | null;
  updateId?: any;
  safeAnswerCb: SafeAnswerCallbackFn;
  confirmAtomically: NonNullable<TelegramUpdateDeps['confirmSalaryAtomically']>;
  saveConfirmation?: TelegramUpdateDeps['recordConfirmationFn'];
  deleteMsg: typeof deleteTelegramMessage;
  editMsgReplyMarkup: typeof editTelegramMessageReplyMarkup;
  claimUpdate: ClaimUpdateFn;
}): Promise<boolean> {
  const {
    botToken,
    chatId,
    record,
    hrContact,
    cbMessageId,
    parsedOrigMsgId,
    parsedHasDetailBtn,
    promptTokenToDelete,
    updateId,
    safeAnswerCb,
    confirmAtomically,
    saveConfirmation,
    deleteMsg,
    editMsgReplyMarkup,
    claimUpdate,
  } = params;

  inFlightConfirmRecordIds.add(record.payrollRecordId);
  try {
    let result: AtomicConfirmResult;
    try {
      result = await confirmAtomically({
        recordId: record.payrollRecordId,
        chatId,
        fallbackRecord: record,
      });
    } catch (confirmErr) {
      console.error(
        `[Telegram] Salary confirmation failed for ${record.payrollRecordId}:`,
        sanitizeTelegramLog(confirmErr)
      );
      await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.CONFIRMATION_FAILED, true);
      return false;
    }

    if (result.status === 'already_confirmed') {
      await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.ALREADY_CONFIRMED, true);
      await claimUpdateAfterSuccess(updateId, { chatId, command: 'confirm_final_dup' }, claimUpdate);
      return true;
    }

    if (result.status === 'unauthorized') {
      await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.UNAUTHORIZED, true);
      await claimUpdateAfterSuccess(updateId, { chatId, command: 'security_denied' }, claimUpdate);
      return true;
    }

    if (result.status === 'not_found') {
      await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.RECORD_NOT_FOUND, true);
      return true;
    }

    if (result.status !== 'confirmed') {
      await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.CONFIRMATION_FAILED, true);
      return false;
    }

    if (saveConfirmation) {
      await saveConfirmation(
        record.payrollRecordId,
        record.payrollMonth,
        record.employeeId,
        chatId,
        'telegram_employee'
      );
    }

    if (promptTokenToDelete) {
      pendingConfirmPrompts.delete(promptTokenToDelete);
    }

    await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.CONFIRMED_TOAST, false);

    // Remove temporary confirmation prompt message
    if (cbMessageId && cbMessageId !== parsedOrigMsgId) {
      await deleteMsg(botToken, chatId, cbMessageId).catch(() => {});
    }

    // Synchronize Confirm -> ☑️ Confirmed Salary on all existing non-deleted messages
    // (both Notification Summary and Full Salary Details when both exist).
    const syncTargets = getExistingSalaryMessagesForSync({
      recordId: record.payrollRecordId,
      chatId,
      record: result.record || record,
      parsedOrigMsgId,
      parsedHasDetailBtn,
    });

    for (const target of syncTargets) {
      const updatedKeyboard =
        target.kind === 'summary'
          ? buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, true)
          : buildSalaryDetailInlineKeyboard(record.payrollRecordId, hrContact, true);

      const attemptEditMarkup = () =>
        editMsgReplyMarkup(botToken, chatId, target.messageId, updatedKeyboard).catch((err) => ({
          ok: false as const,
          description: sanitizeTelegramLog(err),
          error_code: undefined as number | undefined,
        }));

      let editRes = await attemptEditMarkup();
      const isPermanentClientError =
        typeof editRes?.error_code === 'number' &&
        editRes.error_code >= 400 &&
        editRes.error_code < 500 &&
        editRes.error_code !== 429;
      if (!editRes?.ok && !isPermanentClientError) {
        await new Promise((r) => setTimeout(r, 250));
        editRes = await attemptEditMarkup();
      }
      if (!editRes?.ok) {
        console.warn(
          `[Telegram] Could not update Confirm button on ${target.kind} message_id=${target.messageId} (chat=${maskTelegramChatId(chatId)}):`,
          sanitizeTelegramLog(editRes?.description)
        );
      }
    }

    // Do NOT send any additional confirmation success message after confirming;
    // the updated ☑️ Confirmed Salary button + existing Full Salary Details / Summary remain clean.
    await claimUpdateAfterSuccess(updateId, { chatId, command: 'confirm_final_success' }, claimUpdate);
    return true;
  } finally {
    inFlightConfirmRecordIds.delete(record.payrollRecordId);
  }
}

/**
 * Isolated Legacy Handler: Report a Problem (backward compatibility for legacy sent messages).
 */
async function handleLegacyReportProblemCallback(params: {
  botToken: string;
  chatId: string;
  record: PayrollRecord;
  hrContact: HrContactSettings | null;
  updateId?: any;
  safeAnswerCb: SafeAnswerCallbackFn;
  sendMsg: typeof sendTelegramMessage;
  claimUpdate: ClaimUpdateFn;
}): Promise<boolean> {
  const { botToken, chatId, record, hrContact, updateId, safeAnswerCb, sendMsg, claimUpdate } = params;
  const sharedContactBtn = buildSharedContactButton(hrContact);

  pendingDisputes[chatId] = {
    recordId: record.payrollRecordId,
    monthId: record.payrollMonth,
    employeeId: record.employeeId,
  };

  await safeAnswerCb('Please type and send your explanation.');
  const disputeMsg = `⚠️ <b>Report a Problem (${escapeTelegramHtml(formatTelegramPayrollMonth(record.payrollMonth))})</b>\n\nPlease reply with a text message explaining the discrepancy, or contact HR directly.`;
  const disputeKeyboard = sharedContactBtn
    ? { inline_keyboard: [[sharedContactBtn]] }
    : undefined;

  const dispRes = await sendMsg(botToken, chatId, disputeMsg, disputeKeyboard, 'HTML');
  if (dispRes.ok) {
    await claimUpdateAfterSuccess(updateId, { chatId, command: 'report_problem', messageId: dispRes.result?.message_id }, claimUpdate);
    return true;
  }
  return false;
}

async function handleTelegramUpdateInternal(
  update: any,
  botToken: string,
  updateId?: any,
  deps?: TelegramUpdateDeps
): Promise<boolean> {
  const sendMsg = deps?.sendMessage ?? sendTelegramMessage;
  const answerCb = deps?.answerCallback ?? answerCallbackQuery;
  const editMsgReplyMarkup = deps?.editMessageReplyMarkup ?? editTelegramMessageReplyMarkup;
  const deleteMsg = deps?.deleteMessage ?? deleteTelegramMessage;
  const getHrContact = deps?.getHrContact ?? (() => getHrContactSettings());
  const claimUpdate = deps?.claimUpdateId ?? claimTelegramUpdateIdInFirestore;
  const getRecord = deps?.getPayrollRecord ?? getPayrollRecordByExactId;
  const getEmployee = deps?.getEmployee ?? (async (employeeId: string): Promise<Partial<Employee> | null> => {
    const targetId = String(employeeId || '').trim().toUpperCase();
    if (!targetId) return null;
    const fromCache = readServerEmployeesCache().find(
      (e) => e.employeeId?.trim().toUpperCase() === targetId
    );
    return fromCache || null;
  });
  const saveConfirmation = deps?.recordConfirmationFn;
  const confirmAtomically = deps?.confirmSalaryAtomically ?? confirmPayrollRecordAtomically;
  const saveDispute = deps?.recordDisputeFn ?? (async () => {});

  // 2. Handle Callback Query (Inline Buttons: strictly isolated per-button routing)
  if (update.callback_query) {
    const cb = update.callback_query;
    const chatId = String(cb.from?.id || cb.message?.chat?.id || '').trim();
    const cbData = String(cb.data || '');
    const cbId = cb.id;
    let callbackAnswered = false;

    const safeAnswerCb: SafeAnswerCallbackFn = async (text?: string, showAlert = false) => {
      if (callbackAnswered || !cbId) return undefined;
      callbackAnswered = true;
      return await answerCb(botToken, cbId, text, showAlert);
    };

    try {
      if (!chatId) {
        await safeAnswerCb('Unable to identify your Telegram account.');
        return false;
      }

      const parsed = parseTelegramCallbackData(cbData);

      if (parsed.kind === 'invalid') {
        await safeAnswerCb('Invalid request action.');
        return true;
      }

      if (parsed.kind === 'unknown') {
        await safeAnswerCb('Unsupported action.');
        return true;
      }

      // ACTION: Legacy Copy ID callback fallback (new /start buttons use native Telegram copy_text)
      if (parsed.kind === 'copy_id') {
        await safeAnswerCb(
          'Please send /start again to receive the updated one-tap Copy ID button.',
          true
        );
        await claimUpdateAfterSuccess(
          updateId,
          { chatId, command: `${parsed.action}_legacy` },
          claimUpdate
        );
        return true;
      }

      // ACTION: Already confirmed button click handler (authoritatively verify against stored record)
      if (parsed.kind === 'confirmed_done') {
        const recId = parsed.recordId?.trim();
        if (recId) {
          const currentRec = await getRecord(recId).catch(() => null);
          if (currentRec && currentRec.telegramChatId && String(currentRec.telegramChatId).trim() !== chatId) {
            await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.UNAUTHORIZED, true);
            await claimUpdateAfterSuccess(updateId, { chatId, command: 'security_denied' }, claimUpdate);
            return true;
          }
        }
        await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.ALREADY_CONFIRMED, true);
        await claimUpdateAfterSuccess(updateId, { chatId, command: 'confirmed_done' }, claimUpdate);
        return true;
      }

      // Resolve recordId & confirmation prompt metadata cleanly
      let recordId = '';
      let parsedOrigMsgId: number | undefined;
      let parsedHasDetailBtn = true;
      let promptTokenToDelete: string | null = null;

      if (parsed.kind === 'confirm_final_token' || parsed.kind === 'confirm_cancel_token') {
        const promptMeta = pendingConfirmPrompts.get(parsed.token);
        if (!promptMeta) {
          await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.EXPIRED, true);
          if (cb.message?.message_id) {
            await deleteMsg(botToken, chatId, cb.message.message_id).catch(() => {});
          }
          await claimUpdateAfterSuccess(updateId, { chatId, command: `${parsed.action}_expired` }, claimUpdate);
          return true;
        }
        if (promptMeta.chatId !== chatId) {
          await safeAnswerCb(
            '⛔ Security Verification Failed: You are not authorized to manage this salary record.',
            true
          );
          await claimUpdateAfterSuccess(updateId, { chatId, command: 'security_denied' }, claimUpdate);
          return true;
        }
        recordId = promptMeta.recordId;
        parsedOrigMsgId = promptMeta.origMsgId;
        parsedHasDetailBtn = promptMeta.hasDetailBtn;
        promptTokenToDelete = parsed.token;
      } else if (parsed.kind === 'confirm_final') {
        recordId = parsed.recordId;
        parsedOrigMsgId = parsed.origMsgId;
        parsedHasDetailBtn = parsed.hasDetailBtn;
      } else {
        recordId = parsed.recordId;
      }

      if (!recordId) {
        await safeAnswerCb('Invalid record identifier.');
        return true;
      }

      // Retrieve exact payroll record using complete payrollRecordId without splitting by underscore
      const record = await getRecord(recordId);

      if (!record) {
        await safeAnswerCb(TELEGRAM_CONFIRM_MESSAGES.RECORD_NOT_FOUND, true);
        return true;
      }

      // SECURITY REQUIREMENT:
      // Verify Telegram Chat ID ownership against registered Chat ID on every callback
      if (!record.telegramChatId || String(record.telegramChatId).trim() !== chatId) {
        await safeAnswerCb(
          '⛔ Security Verification Failed: You are not authorized to view or manage this salary record.',
          true
        );
        await sendMsg(
          botToken,
          chatId,
          '⛔ <b>Security Verification Failed</b>\n\nYour Telegram account does not match the registered employee for this salary statement. You can only access your own payroll details.'
        );
        await claimUpdateAfterSuccess(updateId, { chatId, command: 'security_denied' }, claimUpdate);
        return true;
      }

      const hrContact = await getHrContact();

      // Strictly mutually exclusive per-button dispatch: each action executes ONLY its own handler.
      switch (parsed.kind) {
        case 'detail':
          return await handleSalaryDetailsCallback({
            botToken,
            chatId,
            callbackQueryId: cbId,
            cbMessage: cb.message,
            record,
            hrContact,
            updateId,
            safeAnswerCb,
            getEmployee,
            sendMsg,
            deleteMsg,
            claimUpdate,
          });

        case 'confirm_prompt':
          return await handleSalaryConfirmPromptCallback({
            botToken,
            chatId,
            record,
            cbMessage: cb.message,
            updateId,
            safeAnswerCb,
            sendMsg,
            claimUpdate,
          });

        case 'confirm_cancel':
        case 'confirm_cancel_token':
          return await handleSalaryConfirmCancelCallback({
            botToken,
            chatId,
            cbMessageId: cb.message?.message_id,
            promptTokenToDelete,
            updateId,
            safeAnswerCb,
            deleteMsg,
            claimUpdate,
          });

        case 'confirm_final':
        case 'confirm_final_token':
          return await handleSalaryConfirmFinalCallback({
            botToken,
            chatId,
            record,
            hrContact,
            cbMessageId: cb.message?.message_id,
            parsedOrigMsgId,
            parsedHasDetailBtn,
            promptTokenToDelete,
            updateId,
            safeAnswerCb,
            confirmAtomically,
            saveConfirmation,
            deleteMsg,
            editMsgReplyMarkup,
            claimUpdate,
          });

        case 'report_problem':
          return await handleLegacyReportProblemCallback({
            botToken,
            chatId,
            record,
            hrContact,
            updateId,
            safeAnswerCb,
            sendMsg,
            claimUpdate,
          });
      }
    } catch (cbErr) {
      console.error('[Telegram] Callback query processing error:', sanitizeTelegramLog(cbErr));
      const isConfirmAction = /^(confirm|confirm_salary|cf|cft|confirm_final):/.test(cbData.trim());
      await safeAnswerCb(
        isConfirmAction
          ? TELEGRAM_CONFIRM_MESSAGES.CONFIRMATION_FAILED
          : 'Unable to process request right now. Please try again.',
        isConfirmAction
      ).catch(() => {});
      return false;
    }
  }

  // 3. Handle Text Messages
  if (update.message) {
    const msg = update.message;
    const chatId = String(msg.chat?.id || '').trim();
    const text = (msg.text || '').trim();

    if (!chatId) {
      console.warn('[Telegram] Received message without valid chat.id');
      return false;
    }

    // Command /start: Send ONE Khmer welcome message with vertical Copy ID & shared Contact buttons
    if (isTelegramStartCommand(text)) {
      return await handleStartCommand({
        botToken,
        chatId,
        messageId: msg.message_id,
        messageDate: msg.date,
        updateId,
        getHrContact,
        sendMsg,
        claimUpdate,
      });
    }

    // Check if employee is replying to a pending dispute
    if (pendingDisputes[chatId]) {
      const disputeInfo = pendingDisputes[chatId];
      delete pendingDisputes[chatId];

      const existing = await getRecord(disputeInfo.recordId);
      if (existing) {
        const now = new Date().toISOString();
        existing.confirmationStatus = 'disputed';
        existing.disputeRemark = text;
        existing.disputedAt = now;
        existing.updatedDate = now;
        writeServerRecordsCache([existing]);
      }

      await saveDispute(
        disputeInfo.recordId,
        disputeInfo.monthId,
        disputeInfo.employeeId,
        chatId,
        text,
        'telegram_employee'
      );

      const dispReply = await sendMsg(
        botToken,
        chatId,
        `📝 <b>Dispute Recorded</b>\n\nYour message has been forwarded to HR:\n<i>"${escapeTelegramHtml(text)}"</i>\n\nHR will review your statement and contact you.`,
        undefined,
        'HTML'
      );

      if (dispReply.ok) {
        await claimUpdateAfterSuccess(updateId, { chatId, command: 'dispute_reply', messageId: dispReply.result?.message_id }, claimUpdate);
        return true;
      }
      return false;
    }

    // Default response for other messages
    const defRes = await sendMsg(
      botToken,
      chatId,
      `Hello! Your Telegram Chat ID is: <code>${escapeTelegramHtml(chatId)}</code>\n\nPlease provide this Chat ID to HR to receive your monthly salary statements.`,
      undefined,
      'HTML'
    );
    if (defRes.ok) {
      await claimUpdateAfterSuccess(updateId, { chatId, command: 'other', messageId: defRes.result?.message_id }, claimUpdate);
      return true;
    }
    return false;
  }

  return true;
}

/**
 * Sends a message via Telegram Bot API.
 * Allows setting parseMode to null for plain text messages with natural line breaks.
 */
export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
  replyMarkup?: any,
  parseMode: 'HTML' | 'Markdown' | null = 'HTML'
): Promise<{ ok: boolean; result?: any; description?: string; error_code?: number }> {
  try {
    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const body: Record<string, any> = {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
    };
    if (parseMode) {
      body.parse_mode = parseMode;
    }
    if (replyMarkup) {
      body.reply_markup = replyMarkup;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    const data = await res.json();
    return data;
  } catch (err: any) {
    return { ok: false, description: err?.message || 'Network error communicating with Telegram API' };
  }
}

/**
 * Answers a Telegram callback query immediately and checks Telegram's response.
 */
async function answerCallbackQuery(
  botToken: string,
  callbackQueryId: string,
  text?: string,
  showAlert = false
): Promise<{ ok: boolean; description?: string; error_code?: number }> {
  try {
    const url = `https://api.telegram.org/bot${botToken}/answerCallbackQuery`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        ...(text !== undefined ? { text } : {}),
        show_alert: showAlert,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    if (!data.ok) {
      console.warn(
        `[Telegram] answerCallbackQuery returned non-ok (${data.error_code || res.status}):`,
        sanitizeTelegramLog(data.description)
      );
    }
    return data;
  } catch (err: any) {
    console.error('[Telegram] Error answering callback query:', sanitizeTelegramLog(err));
    return { ok: false, description: err?.message || 'Network error answering callback query' };
  }
}

/**
 * Updates inline keyboard reply_markup of an existing Telegram message.
 * Treats "message is not modified" as non-fatal success and returns Telegram's response payload.
 */
export async function editTelegramMessageReplyMarkup(
  botToken: string,
  chatId: string,
  messageId: number,
  replyMarkup: any
): Promise<{ ok: boolean; result?: any; description?: string; error_code?: number; alreadyCleared?: boolean }> {
  const numericMessageId = Math.trunc(Number(messageId));
  if (!chatId || !Number.isInteger(numericMessageId) || numericMessageId <= 0) {
    return {
      ok: false,
      description: 'Invalid chat_id or message_id for editMessageReplyMarkup',
    };
  }

  try {
    const url = `https://api.telegram.org/bot${botToken}/editMessageReplyMarkup`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: numericMessageId,
        reply_markup: replyMarkup,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    if (!data.ok && /message is not modified/i.test(String(data.description || ''))) {
      return { ok: true, alreadyCleared: true };
    }
    if (!data.ok) {
      const errCode = data.error_code || res.status;
      console.error(
        `[Telegram] editMessageReplyMarkup failed (chat=${maskTelegramChatId(chatId)}, message_id=${numericMessageId}, code=${errCode}):`,
        sanitizeTelegramLog(data.description)
      );
      return {
        ok: false,
        error_code: errCode,
        description: sanitizeTelegramLog(data.description) || `HTTP ${res.status}`,
      };
    }
    return { ok: true, result: data.result };
  } catch (err: any) {
    const safeDesc = sanitizeTelegramLog(err) || 'Network error editing message reply markup';
    console.error(
      `[Telegram] editMessageReplyMarkup exception (chat=${maskTelegramChatId(chatId)}, message_id=${numericMessageId}):`,
      safeDesc
    );
    return { ok: false, description: safeDesc };
  }
}

/**
 * Ensures the official Telegram Bot command menu has strictly ONE clean `/start` command
 * in the `default` scope (preserving any distinct non-start commands), and removes any
 * redundant duplicate registrations in narrower global scopes or language overrides.
 * Never modifies Bot Token, Webhook URL, or polling configuration.
 */
export async function ensureBotStartCommandRegistered(
  botToken: string,
  deps?: {
    fetchFn?: typeof fetch;
  }
): Promise<{
  ok: boolean;
  updated: boolean;
  cleanedScopes?: string[];
  commands?: Array<{ command: string; description: string }>;
  error?: string;
}> {
  if (!botToken || !botToken.trim()) {
    return { ok: false, updated: false, error: 'Missing bot token' };
  }

  const fetchImpl = deps?.fetchFn ?? fetch;
  const canonicalStartCommand = {
    command: 'start',
    description: 'Start Prime Way Payroll Bot',
  };

  const postTelegram = async (method: string, payload?: Record<string, any>) => {
    const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    return { status: res.status, data };
  };

  try {
    // 1. Clean redundant secondary scopes & language overrides that could cause duplicate /start entries
    const redundantScopePayloads: Array<{ label: string; payload: Record<string, any> }> = [
      { label: 'all_private_chats', payload: { scope: { type: 'all_private_chats' } } },
      { label: 'all_group_chats', payload: { scope: { type: 'all_group_chats' } } },
      { label: 'all_chat_administrators', payload: { scope: { type: 'all_chat_administrators' } } },
      { label: 'default:en', payload: { scope: { type: 'default' }, language_code: 'en' } },
      { label: 'default:zh', payload: { scope: { type: 'default' }, language_code: 'zh' } },
      { label: 'default:km', payload: { scope: { type: 'default' }, language_code: 'km' } },
    ];

    const cleanedScopes: string[] = [];
    for (const item of redundantScopePayloads) {
      const check = await postTelegram('getMyCommands', item.payload);
      const list: Array<{ command: string; description: string }> =
        check.data?.ok && Array.isArray(check.data.result) ? check.data.result : [];
      if (list.length > 0) {
        const del = await postTelegram('deleteMyCommands', item.payload);
        if (del.data?.ok) {
          cleanedScopes.push(item.label);
        }
      }
    }

    // 2. Inspect default scope and deduplicate commands so strictly ONE canonical `/start` exists
    const defaultCheck = await postTelegram('getMyCommands', { scope: { type: 'default' } });
    const existing: Array<{ command: string; description: string }> =
      defaultCheck.data?.ok && Array.isArray(defaultCheck.data.result) ? defaultCheck.data.result : [];

    const startMatches = existing.filter((c) => String(c?.command || '').trim().toLowerCase() === 'start');
    const otherCommands: Array<{ command: string; description: string }> = [];
    const seenOther = new Set<string>();
    for (const cmd of existing) {
      const normalized = String(cmd?.command || '').trim().toLowerCase();
      if (!normalized || normalized === 'start' || seenOther.has(normalized)) continue;
      seenOther.add(normalized);
      otherCommands.push({
        command: normalized,
        description: String(cmd?.description || '').trim() || normalized,
      });
    }

    const desiredCommands = [canonicalStartCommand, ...otherCommands];
    const alreadyExact =
      startMatches.length === 1 &&
      existing.length === desiredCommands.length &&
      existing[0]?.command === canonicalStartCommand.command &&
      existing[0]?.description === canonicalStartCommand.description;

    if (alreadyExact) {
      return { ok: true, updated: cleanedScopes.length > 0, cleanedScopes, commands: existing };
    }

    const setResult = await postTelegram('setMyCommands', {
      scope: { type: 'default' },
      commands: desiredCommands,
    });

    if (!setResult.data?.ok) {
      return {
        ok: false,
        updated: false,
        cleanedScopes,
        error: sanitizeTelegramLog(setResult.data?.description || `HTTP ${setResult.status}`),
      };
    }

    console.log(
      `[Telegram] Synchronized single /start bot command in default scope via setMyCommands (count=${desiredCommands.length}, cleanedScopes=${cleanedScopes.length}).`
    );
    return { ok: true, updated: true, cleanedScopes, commands: desiredCommands };
  } catch (err: any) {
    return {
      ok: false,
      updated: false,
      error: sanitizeTelegramLog(err) || 'Failed to register /start bot command',
    };
  }
}

/**
 * Deletes a temporary Telegram message (e.g. compact confirmation prompt).
 */
export async function deleteTelegramMessage(
  botToken: string,
  chatId: string,
  messageId: number
): Promise<{ ok: boolean; description?: string; error_code?: number }> {
  try {
    const url = `https://api.telegram.org/bot${botToken}/deleteMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await res.json().catch(() => ({ ok: res.ok }));
    if (!data.ok) {
      console.warn(
        `[Telegram] deleteMessage returned non-ok (${data.error_code || res.status}):`,
        sanitizeTelegramLog(data.description)
      );
    }
    return data;
  } catch (err: any) {
    console.warn('[Telegram] Error deleting message:', sanitizeTelegramLog(err));
    return { ok: false, description: err?.message || 'Network error deleting message' };
  }
}

// ---------------------- API ROUTES ----------------------

/**
 * Probes whether a webhook URL is publicly reachable by Telegram without auth redirects (e.g. 302 Found).
 */
async function probeWebhookReachability(targetWebhookUrl: string): Promise<{
  reachable: boolean;
  status?: number;
  reason?: string;
}> {
  try {
    const res = await fetch(targetWebhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ __webhook_probe: true }),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });

    if (res.status === 200) {
      const data = await res.json().catch(() => null);
      if (data && data.ok === true && data.probe === true) {
        return { reachable: true, status: 200 };
      }
      return {
        reachable: false,
        status: 200,
        reason: 'Endpoint returned 200 without expected webhook probe payload',
      };
    }

    return {
      reachable: false,
      status: res.status,
      reason: `HTTP ${res.status} (${res.status >= 300 && res.status < 400 ? 'Auth/Proxy Redirect blocks Telegram webhook POSTs' : 'Non-200 response'})`,
    };
  } catch (err: any) {
    return {
      reachable: false,
      reason: sanitizeTelegramLog(err) || 'Webhook probe failed',
    };
  }
}

export function isTransientNetworkError(err: unknown): boolean {
  const errObj = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } } | null;
  const name = String(errObj?.name || '').toLowerCase();
  const msg = String(errObj?.message || err || '').toLowerCase();
  const code = String(errObj?.code || errObj?.cause?.code || '').toLowerCase();
  const causeMsg = String(errObj?.cause?.message || '').toLowerCase();
  const combined = `${name} ${msg} ${code} ${causeMsg}`;
  return /fetch failed|econnreset|econnrefused|enotfound|etimedout|eai_again|ehostunreach|enetunreach|und_err_|aborted|timeout|network/i.test(
    combined
  );
}

export function computePollerBackoffMs(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) return 0;
  return Math.min(60000, 5000 * Math.pow(2, consecutiveFailures - 1));
}

export async function checkTelegramWebhookStatus(
  botToken: string
): Promise<{ active: boolean; networkError: boolean }> {
  const now = Date.now();
  if (cachedWebhookActive !== null && now - lastCheckedWebhookTime < 8000) {
    return { active: cachedWebhookActive, networkError: false };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { active: cachedWebhookActive ?? false, networkError: res.status >= 500 };
    }
    const data = await res.json();
    lastCheckedWebhookTime = now;
    if (data.ok && data.result?.url && typeof data.result.url === 'string' && data.result.url.trim().length > 0) {
      const registeredUrl = data.result.url.trim();
      const lastErrMsg = String(data.result.last_error_message || '');
      const hasWebhookDeliveryError = /302|401|403|Wrong response from the webhook|Connection refused|Failed to resolve/i.test(lastErrMsg);

      if (hasWebhookDeliveryError) {
        const probe = await probeWebhookReachability(registeredUrl);
        if (!probe.reachable) {
          console.warn(
            `[Telegram] Detected unreachable webhook (${registeredUrl}: ${lastErrMsg}). Switching to polling mode.`
          );
          await fetch(`https://api.telegram.org/bot${botToken}/deleteWebhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ drop_pending_updates: false }),
            signal: AbortSignal.timeout(8000),
          }).catch(() => {});
          cachedWebhookActive = false;
          return { active: false, networkError: false };
        }
      }

      cachedWebhookActive = true;
      return { active: true, networkError: false };
    }
    if (data.ok) {
      cachedWebhookActive = false;
      return { active: false, networkError: false };
    }
    return { active: cachedWebhookActive ?? false, networkError: false };
  } catch (err) {
    if (!isTransientNetworkError(err)) {
      console.warn('[Telegram] Could not check getWebhookInfo:', sanitizeTelegramLog(err));
    }
    return { active: cachedWebhookActive ?? false, networkError: true };
  }
}

/**
 * Checks whether an active, reachable webhook is registered on Telegram's servers.
 * Automatically clears broken auth-redirect webhooks (e.g. 302 Found) so polling can recover updates.
 */
async function isWebhookActiveOnTelegram(botToken: string): Promise<boolean> {
  const status = await checkTelegramWebhookStatus(botToken);
  return status.active;
}

/**
 * Automatically configures or verifies the Telegram Webhook with Telegram servers.
 * Verifies public reachability before enabling webhook mode; falls back cleanly to polling
 * if APP_URL sits behind an auth redirect (e.g. 302 Found in AI Studio dev preview).
 */
export async function syncTelegramWebhook(botToken: string): Promise<{
  ok: boolean;
  message: string;
  mode?: 'webhook' | 'polling';
  webhookUrl?: string;
  telegramResult?: any;
}> {
  try {
    const rawAppUrl = process.env.APP_URL || '';
    const cleanAppUrl = rawAppUrl.trim().replace(/\/$/, '');
    if (!cleanAppUrl || cleanAppUrl === 'MY_APP_URL') {
      return { ok: false, mode: 'polling', message: 'APP_URL environment variable is not configured. Using polling mode.' };
    }

    const targetWebhookUrl = `${cleanAppUrl}/api/telegram/webhook`;
    const [infoRes, probe] = await Promise.all([
      fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`, { signal: AbortSignal.timeout(8000) }),
      probeWebhookReachability(targetWebhookUrl),
    ]);
    const infoData = await infoRes.json();

    if (!probe.reachable) {
      const currentUrl = infoData.ok ? String(infoData.result?.url || '').trim() : '';
      const lastErrMsg = infoData.ok ? String(infoData.result?.last_error_message || '') : '';
      const pendingCount = infoData.ok ? Number(infoData.result?.pending_update_count || 0) : 0;

      if (currentUrl && currentUrl === targetWebhookUrl) {
        // Clear ONLY this server's own unreachable/302 webhook — never delete an external production/Render webhook.
        // Drop queued retries only when recovering from a broken 302/auth redirect backlog to avoid stale bursts.
        const dropStale = pendingCount > 0 && /302|401|403|Wrong response/i.test(lastErrMsg);
        await fetch(`https://api.telegram.org/bot${botToken}/deleteWebhook`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ drop_pending_updates: dropStale }),
          signal: AbortSignal.timeout(8000),
        });
        console.warn(
          `[Telegram] Cleared unreachable webhook (${currentUrl} -> ${probe.reason}). Activated single-mode Polling.`
        );
      }
      cachedWebhookActive = false;
      lastCheckedWebhookTime = Date.now();
      return {
        ok: true,
        mode: 'polling',
        message: `Webhook URL (${targetWebhookUrl}) is not publicly reachable (${probe.reason}). Single-mode Polling activated so /start and callbacks respond reliably.`,
      };
    }

    if (infoData.ok && infoData.result?.url === targetWebhookUrl) {
      cachedWebhookActive = true;
      lastCheckedWebhookTime = Date.now();
      return {
        ok: true,
        mode: 'webhook',
        message: `Webhook is already configured and pointing to ${targetWebhookUrl}`,
        webhookUrl: targetWebhookUrl,
        telegramResult: infoData.result,
      };
    }

    const setRes = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: targetWebhookUrl,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const setData = await setRes.json();
    if (setData.ok) {
      cachedWebhookActive = true;
      lastCheckedWebhookTime = Date.now();
      console.log(`[Telegram] Webhook successfully registered: ${targetWebhookUrl}`);
      return {
        ok: true,
        mode: 'webhook',
        message: `Webhook successfully registered: ${targetWebhookUrl}`,
        webhookUrl: targetWebhookUrl,
        telegramResult: setData.result,
      };
    } else {
      console.warn(`[Telegram] Failed to set webhook:`, sanitizeTelegramLog(setData.description));
      return {
        ok: false,
        message: setData.description || 'Failed to set webhook',
      };
    }
  } catch (err: any) {
    console.error('[Telegram] Error syncing webhook:', sanitizeTelegramLog(err));
    return { ok: false, message: sanitizeTelegramLog(err) || 'Error registering webhook' };
  }
}

/**
 * Probes a candidate public CMS URL to verify it is genuinely deployed and reachable
 * (catching Firebase Hosting "Site Not Found" 404 pages and AI Studio auth redirects).
 */
async function probePublicCmsLoginUrl(targetUrl: string): Promise<CmsUrlProbeResult> {
  try {
    const probeRes = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(3500),
    });
    const location = probeRes.headers.get('location');
    const bodySnippet = probeRes.status < 300 || probeRes.status === 404
      ? (await probeRes.text().catch(() => '')).slice(0, 600)
      : '';
    const firstPass = classifyCmsUrlProbeResult({
      httpStatus: probeRes.status,
      location,
      bodySnippet,
    });

    // If a short link redirects to a public AI Studio Share URL, treat as live immediately
    if (firstPass.status === 'live_redirect' && firstPass.redirectLocation && isPublicAiStudioShareUrl(firstPass.redirectLocation)) {
      return firstPass;
    }

    // If a short link redirects to another public destination, verify the final destination is also live
    if (firstPass.status === 'live_redirect' && firstPass.redirectLocation && /^https?:\/\//i.test(firstPass.redirectLocation)) {
      try {
        const destRes = await fetch(firstPass.redirectLocation, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(3500),
        });
        const destLocation = destRes.headers.get('location');
        const destBody = destRes.status < 300 || destRes.status === 404
          ? (await destRes.text().catch(() => '')).slice(0, 600)
          : '';
        const destPass = classifyCmsUrlProbeResult({
          httpStatus: destRes.status,
          location: destLocation,
          bodySnippet: destBody,
        });
        if (!destPass.reachable) {
          return destPass;
        }
      } catch {
        // Keep firstPass if redirect target probe times out
      }
    }

    return firstPass;
  } catch (err: any) {
    return classifyCmsUrlProbeResult({
      networkError: sanitizeTelegramLog(err) || 'Connection timed out or DNS not resolved',
    });
  }
}

/**
 * GET /api/system/access-url
 * Authenticated Admin: Returns the live deployed CMS Access URL, clean /pwpayroll URL,
 * and live reachability status (catching undeployed Site Not Found domains).
 */
app.get('/api/system/access-url', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Valid HR Admin authentication required.' });
      return;
    }

    const requestProtocol = (req.headers['x-forwarded-proto'] as string) || req.protocol;
    const requestHost = (req.headers['x-forwarded-host'] as string) || req.get('host');

    const fsSettings = await getCachedFirestoreTelegramSettings(authResult.idToken).catch(() => null);
    const localSettings = readLocalSettingsFile();
    const savedPublicUrl =
      (fsSettings?.publicCmsUrl && fsSettings.publicCmsUrl.trim()) ||
      (localSettings?.publicCmsUrl && localSettings.publicCmsUrl.trim()) ||
      null;

    let result = resolveCmsAccessUrl({
      publicCmsUrlEnv:
        savedPublicUrl ||
        process.env.PUBLIC_CMS_URL ||
        process.env.VITE_PUBLIC_CMS_URL ||
        process.env.FIREBASE_HOSTING_URL,
      sharedAppUrlEnv: process.env.SHARED_APP_URL,
      appUrlEnv: process.env.APP_URL,
      requestProtocol,
      requestHost,
    });

    const suggestedSharedUrl =
      deriveSharedAiStudioUrl(process.env.APP_URL) ||
      deriveSharedAiStudioUrl(requestHost);
    const pwpayrollHostingUrl = 'https://pwpayroll.web.app';
    const firebaseHostingUrl = 'https://gen-lang-client-0566822470.web.app';

    const liveRequestHostResult = resolveCmsAccessUrl({
      requestProtocol,
      requestHost,
    });
    const liveRequestOrigin =
      liveRequestHostResult.available && liveRequestHostResult.url
        ? liveRequestHostResult.url
        : null;

    // Probe Shared URL and pwpayroll.web.app in parallel
    const [sharedProbe, pwpayrollProbe] = await Promise.all([
      suggestedSharedUrl ? probePublicCmsLoginUrl(buildAdminLoginUrl(suggestedSharedUrl)) : Promise.resolve(null),
      probePublicCmsLoginUrl(pwpayrollHostingUrl),
    ]);

    let loginUrl = result.available && result.url ? buildAdminLoginUrl(result.url) : null;
    let activeProbe = loginUrl ? await probePublicCmsLoginUrl(loginUrl) : null;

    // Auto-recover if no URL is configured OR if a previously saved URL is dead (e.g. 404 Site Not Found)
    if (!result.available || !activeProbe?.reachable) {
      if (pwpayrollProbe?.reachable) {
        result = { available: true, url: pwpayrollHostingUrl, source: 'public_env' };
        loginUrl = buildAdminLoginUrl(pwpayrollHostingUrl);
        activeProbe = pwpayrollProbe;
      } else if (liveRequestOrigin && liveRequestOrigin !== result.url) {
        const hostLoginUrl = buildAdminLoginUrl(liveRequestOrigin);
        const hostProbe = await probePublicCmsLoginUrl(hostLoginUrl);
        if (hostProbe.reachable) {
          result = { available: true, url: liveRequestOrigin, source: 'request_host' };
          loginUrl = hostLoginUrl;
          activeProbe = hostProbe;
        }
      }

      if ((!result.available || !activeProbe?.reachable) && sharedProbe?.reachable && suggestedSharedUrl) {
        result = { available: true, url: suggestedSharedUrl, source: 'shared_env' };
        loginUrl = buildAdminLoginUrl(suggestedSharedUrl);
        activeProbe = sharedProbe;
      }

      // Final free fallback: public AI Studio Share URL (requires no Cloud Run billing)
      const freeAiStudioShareUrl = 'https://ai.studio/apps/d17faee9-4b61-42b8-8157-b7c232750657';
      if (!result.available || !activeProbe?.reachable) {
        const shareProbe = await probePublicCmsLoginUrl(freeAiStudioShareUrl);
        if (shareProbe.reachable) {
          result = { available: true, url: freeAiStudioShareUrl, source: 'shared_env' };
          loginUrl = freeAiStudioShareUrl;
          activeProbe = shareProbe;
        }
      }
    }

    res.json({
      ...result,
      loginUrl,
      reachable: activeProbe ? activeProbe.reachable : false,
      probeStatus: activeProbe?.status || (loginUrl ? 'unreachable' : 'site_not_found'),
      probeReason: activeProbe?.reason || null,
      savedPublicUrl,
      suggestedSharedUrl,
      suggestedSharedReachable: Boolean(sharedProbe?.reachable),
      suggestedSharedLoginUrl: suggestedSharedUrl ? buildAdminLoginUrl(suggestedSharedUrl) : null,
      pwpayrollHostingUrl,
      pwpayrollHostingReachable: Boolean(pwpayrollProbe?.reachable),
      firebaseHostingUrl,
    });
  } catch (err: any) {
    res.status(500).json({ available: false, url: null, loginUrl: null, reachable: false, error: sanitizeTelegramLog(err) || 'Failed to resolve CMS URL' });
  }
});

/**
 * POST /api/system/access-url
 * Super Admin Only: Validates reachability and saves or clears a custom/deployed Public CMS Login URL.
 */
app.post('/api/system/access-url', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Valid HR Admin authentication required.' });
      return;
    }
    if (authResult.role !== 'superadmin') {
      res.status(403).json({ error: 'Forbidden: Only Super Admins can update the public CMS Login URL.' });
      return;
    }

    const rawUrl = typeof req.body?.publicCmsUrl === 'string' ? req.body.publicCmsUrl : '';
    const allowUnverified = Boolean(req.body?.allowUnverified);
    const validation = validatePublicCmsUrlInput(rawUrl);
    if (!validation.valid) {
      res.status(400).json({ ok: false, error: validation.error || 'Invalid URL' });
      return;
    }

    const targetPublicUrl = validation.normalizedUrl;

    // Verify that non-empty URLs are genuinely deployed before saving (prevents saving dead Site Not Found links)
    let savedProbe: CmsUrlProbeResult | null = null;
    if (targetPublicUrl) {
      const candidateLoginUrl = buildAdminLoginUrl(targetPublicUrl);
      savedProbe = await probePublicCmsLoginUrl(candidateLoginUrl);
      if (!savedProbe.reachable && !allowUnverified) {
        const msg =
          savedProbe.status === 'site_not_found'
            ? `${candidateLoginUrl} 尚未部署（服务器返回 404 / Site Not Found），在其他浏览器打开将无法登录。请先部署该站点或点击 AI Studio 右上角 Share / Deploy 发布应用后再保存。`
            : savedProbe.status === 'auth_redirect'
            ? `${candidateLoginUrl} 需要 Google / AI Studio 私有登录重定向，其他浏览器或管理员打开会失败。请使用已公开发布的域名或 Cloud Run 地址。`
            : `无法访问 ${candidateLoginUrl}（${savedProbe.reason || '连接失败'}），请确认该域名已部署并可正常访问。`;
        res.status(400).json({
          ok: false,
          reachable: false,
          probeStatus: savedProbe.status,
          error: msg,
        });
        return;
      }
    }

    if (authResult.idToken) {
      await savePublicCmsUrlToFirestore(
        targetPublicUrl,
        authResult.email || 'superadmin',
        authResult.idToken
      );
    }
    writeLocalSettingsFile({ publicCmsUrl: targetPublicUrl || '' });
    invalidateTelegramSettingsCache();

    await saveAuditLogToFirestore(
      'cms_access_url_updated',
      targetPublicUrl
        ? `Updated public CMS login URL to ${targetPublicUrl}`
        : 'Cleared custom public CMS login URL',
      authResult.email || 'superadmin',
      authResult.idToken
    ).catch(() => {});

    const requestProtocol = (req.headers['x-forwarded-proto'] as string) || req.protocol;
    const requestHost = (req.headers['x-forwarded-host'] as string) || req.get('host');
    const resolved = resolveCmsAccessUrl({
      publicCmsUrlEnv:
        targetPublicUrl ||
        process.env.PUBLIC_CMS_URL ||
        process.env.VITE_PUBLIC_CMS_URL ||
        process.env.FIREBASE_HOSTING_URL,
      sharedAppUrlEnv: process.env.SHARED_APP_URL,
      appUrlEnv: process.env.APP_URL,
      requestProtocol,
      requestHost,
    });

    const nextLoginUrl = resolved.available && resolved.url ? buildAdminLoginUrl(resolved.url) : null;
    const finalProbe = nextLoginUrl
      ? savedProbe && targetPublicUrl
        ? savedProbe
        : await probePublicCmsLoginUrl(nextLoginUrl)
      : null;

    res.json({
      ok: true,
      ...resolved,
      loginUrl: nextLoginUrl,
      reachable: finalProbe ? finalProbe.reachable : false,
      probeStatus: finalProbe?.status || (nextLoginUrl ? 'unreachable' : 'site_not_found'),
      probeReason: finalProbe?.reason || null,
      savedPublicUrl: targetPublicUrl,
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: sanitizeTelegramLog(err) || 'Failed to save CMS Login URL' });
  }
});

/**
 * GET /api/telegram/status
 * Returns current bot connectivity status, webhook status, and delivery mode (never returns botToken).
 */
app.get('/api/telegram/status', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Valid HR Admin authentication required.' });
      return;
    }

    const token = await resolveBotToken(undefined, authResult.idToken);
    const appUrl = (process.env.APP_URL || '').trim().replace(/\/$/, '');
    const expectedWebhookUrl = appUrl ? `${appUrl}/api/telegram/webhook` : '';

    if (!token) {
      res.json({
        configured: false,
        message: 'Telegram Bot Token not configured',
        appUrl,
        expectedWebhookUrl,
      });
      return;
    }

    const meRes = await fetch(`https://api.telegram.org/bot${token}/getMe`);
    const meData = await meRes.json();

    if (!meData.ok) {
      res.json({
        configured: false,
        error: meData.description || 'Invalid Telegram Bot Token',
        appUrl,
        expectedWebhookUrl,
      });
      return;
    }

    let webhookInfo: any = null;
    try {
      const whRes = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
      const whData = await whRes.json();
      if (whData.ok) {
        webhookInfo = whData.result;
      }
    } catch (whErr) {
      console.warn('[Telegram] Could not fetch getWebhookInfo:', sanitizeTelegramLog(whErr));
    }

    const isWebhookActive = !!(webhookInfo?.url && typeof webhookInfo.url === 'string' && webhookInfo.url.length > 0);
    const webhookMatchesApp = expectedWebhookUrl ? webhookInfo?.url === expectedWebhookUrl : false;

    res.json({
      configured: true,
      botUsername: meData.result.username,
      botName: meData.result.first_name,
      canJoinGroups: meData.result.can_join_groups,
      appUrl,
      expectedWebhookUrl,
      webhook: {
        active: isWebhookActive,
        url: webhookInfo?.url || '',
        matchesAppUrl: webhookMatchesApp,
        pendingUpdateCount: webhookInfo?.pending_update_count || 0,
        lastErrorDate: webhookInfo?.last_error_date ? new Date(webhookInfo.last_error_date * 1000).toISOString() : null,
        lastErrorMessage: webhookInfo?.last_error_message || null,
        maxConnections: webhookInfo?.max_connections || 40,
      },
      activeMode: isWebhookActive ? 'webhook' : 'polling',
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to check Telegram status' });
  }
});

/**
 * POST /api/telegram/settings
 * Super Admin ONLY: Update and test Telegram bot token with Firestore persistence (preserving hrContact).
 */
app.post('/api/telegram/settings', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized || !authResult.idToken) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }
    if (authResult.role !== 'superadmin') {
      res.status(403).json({ error: 'Forbidden: Only Super Admins can configure Telegram Bot settings.' });
      return;
    }

    const { botToken } = req.body;
    if (!botToken || !String(botToken).trim()) {
      res.status(400).json({ error: 'Bot Token is required' });
      return;
    }

    const cleanToken = String(botToken).trim();
    const meRes = await fetch(`https://api.telegram.org/bot${cleanToken}/getMe`);
    const meData = await meRes.json();

    if (!meData.ok) {
      res.status(400).json({
        error: `Telegram validation failed: ${meData.description || 'Invalid token'}`,
      });
      return;
    }

    // 1. Persist to Firestore using updateMask so existing hrContact is NEVER overwritten
    await saveBotTokenSettingsToFirestore(
      {
        botToken: cleanToken,
        botUsername: meData.result.username,
        botName: meData.result.first_name,
        isActive: true,
        updatedBy: authResult.email,
      },
      authResult.idToken
    );

    // 2. Update local token cache and clear in-memory cache
    writeLocalSettingsFile({
      botToken: cleanToken,
      botUsername: meData.result.username,
      botName: meData.result.first_name,
      isActive: true,
    });
    invalidateTelegramSettingsCache();

    // 3. Auto-sync webhook with Telegram API if APP_URL is configured
    const webhookSyncResult = await syncTelegramWebhook(cleanToken);

    res.json({
      success: true,
      botUsername: meData.result.username,
      botName: meData.result.first_name,
      webhookSync: webhookSyncResult,
    });
  } catch (err: any) {
    console.error('[Telegram] Error saving bot settings:', sanitizeTelegramLog(err));
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to save Telegram settings' });
  }
});

/**
 * GET /api/telegram/hr-contact
 * Retrieves shared HR Contact settings from Firestore for CMS editing/display.
 */
app.get('/api/telegram/hr-contact', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Valid HR Admin authentication required.' });
      return;
    }

    const contact = await getHrContactSettings(authResult.idToken);
    res.json({
      success: true,
      hrContact: contact,
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to retrieve HR contact settings' });
  }
});

/**
 * POST /api/telegram/hr-contact
 * Super Admin ONLY: Updates the single shared HR Contact configuration in Firestore (preserving botToken).
 * Never silently succeeds if Firestore write fails.
 */
app.post('/api/telegram/hr-contact', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized || !authResult.idToken) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }
    if (authResult.role !== 'superadmin') {
      res.status(403).json({ error: 'Forbidden: Only Super Admins can update HR Contact settings.' });
      return;
    }

    const { displayName, telegramUsername, description, isEnabled } = req.body;
    const enabled = isEnabled !== false;
    const cleanDisplayName = String(displayName || '').trim();
    const rawUsername = String(telegramUsername || '').trim();
    const cleanUser = cleanTelegramUsername(rawUsername);

    if (enabled) {
      if (!cleanDisplayName) {
        res.status(400).json({ error: 'Contact Display Name is required when HR Contact is enabled.' });
        return;
      }
      if (!cleanUser) {
        res.status(400).json({ error: 'A valid Telegram Username (e.g. @username) is required when HR Contact is enabled.' });
        return;
      }
    }

    const contact: HrContactSettings = {
      displayName: cleanDisplayName,
      telegramUsername: cleanUser ? `@${cleanUser}` : rawUsername,
      description: String(description || '').trim(),
      isEnabled: enabled,
    };

    // Persist to Firestore (using updateMask so botToken is untouched); throws if Firestore fails
    await saveHrContactToFirestore(contact, authResult.email, authResult.idToken);

    // Update local cache and invalidate in-memory cache immediately
    writeLocalSettingsFile({ hrContact: contact });
    invalidateTelegramSettingsCache();

    res.json({
      success: true,
      hrContact: contact,
      message: 'HR Contact Settings successfully updated in Firestore.',
    });
  } catch (err: any) {
    console.error('[Telegram] Error saving HR contact settings:', sanitizeTelegramLog(err));
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to save HR contact settings' });
  }
});

// ---------------------- CENTRALIZED RBAC ROLES ENDPOINTS ----------------------

export interface RoleManagementAuthContext {
  isAuthorized: boolean;
  email: string;
  role: AdminRoleValue | null;
  permissions: string[];
  isReadOnly?: boolean;
  idToken?: string;
}

export async function processRolesGet(
  authResult: RoleManagementAuthContext,
  deps?: {
    getRoles?: (idToken: string) => Promise<RoleDefinition[]>;
  }
): Promise<{ status: number; body: Record<string, any> }> {
  if (!authResult.isAuthorized || !authResult.idToken) {
    return { status: 401, body: { error: 'Unauthorized: Valid HR Admin authentication required.' } };
  }
  const loader = deps?.getRoles ?? getAllRolesFromFirestore;
  const roles = await loader(authResult.idToken);
  return { status: 200, body: { success: true, roles } };
}

export async function processRoleSave(
  authResult: RoleManagementAuthContext,
  rawBody: unknown,
  deps?: {
    saveRole?: (roleDef: RoleDefinition, idToken: string) => Promise<RoleDefinition>;
    saveAuditLog?: (action: string, details: string, email: string, idToken?: string) => Promise<boolean>;
  }
): Promise<{ status: number; body: Record<string, any> }> {
  if (!authResult.isAuthorized || !authResult.idToken) {
    return { status: 401, body: { error: 'Unauthorized: Valid HR Admin authentication required.' } };
  }
  if (authResult.role !== 'superadmin') {
    return { status: 403, body: { error: 'Forbidden: Only Super Admins can manage Role permissions.' } };
  }
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { status: 400, body: { error: 'Invalid role configuration payload.' } };
  }
  const candidate = rawBody as Partial<RoleDefinition>;
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
  if (!name || name.length > 80) {
    return { status: 400, body: { error: 'Role name is required (max 80 characters).' } };
  }
  const rawRoleId = typeof candidate.roleId === 'string' && candidate.roleId.trim()
    ? candidate.roleId.trim().toLowerCase()
    : slugifyRoleName(name);
  if (!rawRoleId || !/^[a-z0-9_-]{1,64}$/.test(rawRoleId)) {
    return { status: 400, body: { error: 'Role ID must use lowercase letters, numbers, underscores, or hyphens.' } };
  }
  const roleId = normalizeRoleId(rawRoleId);
  if (roleId === 'superadmin') {
    return {
      status: 400,
      body: { error: 'Super Admin always retains full access to all modules and cannot be restricted.' },
    };
  }

  const isReadOnly = roleId === 'viewer' ? true : Boolean(candidate.isReadOnly);
  const rolePayload: RoleDefinition = {
    roleId,
    name,
    description: typeof candidate.description === 'string' ? candidate.description.trim().slice(0, 300) : '',
    permissions: sanitizeRolePermissions(roleId, candidate.permissions, isReadOnly),
    isSystem: isSystemRoleId(roleId),
    isReadOnly,
    createdAt: candidate.createdAt,
    updatedBy: authResult.email,
  };

  const saver = deps?.saveRole ?? saveRoleDefinitionToFirestore;
  const saved = await saver(rolePayload, authResult.idToken);

  const auditSaver = deps?.saveAuditLog ?? saveAuditLogToFirestore;
  await auditSaver(
    'role_permissions_updated',
    `Updated RBAC Role "${saved.name}" (${saved.roleId}) permissions: [${saved.permissions.join(', ')}]`,
    authResult.email,
    authResult.idToken
  ).catch(() => false);

  return { status: 200, body: { success: true, role: saved } };
}

export async function processRoleDelete(
  authResult: RoleManagementAuthContext,
  rawRoleId: string,
  deps?: {
    deleteRole?: (roleId: string, idToken: string) => Promise<void>;
    saveAuditLog?: (action: string, details: string, email: string, idToken?: string) => Promise<boolean>;
  }
): Promise<{ status: number; body: Record<string, any> }> {
  if (!authResult.isAuthorized || !authResult.idToken) {
    return { status: 401, body: { error: 'Unauthorized: Valid HR Admin authentication required.' } };
  }
  if (authResult.role !== 'superadmin') {
    return { status: 403, body: { error: 'Forbidden: Only Super Admins can delete roles.' } };
  }
  const roleId = normalizeRoleId(rawRoleId);
  if (!rawRoleId || !/^[a-z0-9_-]{1,64}$/.test(rawRoleId.trim().toLowerCase())) {
    return { status: 400, body: { error: 'Invalid Role ID.' } };
  }
  if (isSystemRoleId(roleId)) {
    return { status: 400, body: { error: `Built-in system role '${roleId}' cannot be deleted.` } };
  }

  const deleter = deps?.deleteRole ?? deleteRoleDefinitionFromFirestore;
  await deleter(roleId, authResult.idToken);

  const auditSaver = deps?.saveAuditLog ?? saveAuditLogToFirestore;
  await auditSaver(
    'role_deleted',
    `Deleted custom RBAC role "${roleId}"`,
    authResult.email,
    authResult.idToken
  ).catch(() => false);

  return { status: 200, body: { success: true, roleId } };
}

app.get('/api/roles', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    const result = await processRolesGet(authResult);
    res.status(result.status).json(result.body);
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to load RBAC roles' });
  }
});

app.post('/api/roles', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    const result = await processRoleSave(authResult, req.body);
    res.status(result.status).json(result.body);
  } catch (err: any) {
    const message = sanitizeTelegramLog(err) || 'Failed to save RBAC role';
    const isForbidden = /403|PERMISSION_DENIED|Forbidden/i.test(message);
    res.status(isForbidden ? 403 : 500).json({ error: message });
  }
});

app.delete('/api/roles/:roleId', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    const result = await processRoleDelete(authResult, String(req.params.roleId || ''));
    res.status(result.status).json(result.body);
  } catch (err: any) {
    const message = sanitizeTelegramLog(err) || 'Failed to delete RBAC role';
    const isForbidden = /403|PERMISSION_DENIED|Forbidden/i.test(message);
    res.status(isForbidden ? 403 : 500).json({ error: message });
  }
});

// ---------------------- TAX & FX SETTINGS ENDPOINTS (RBAC ENFORCED) ----------------------

export interface TaxSettingsAuthContext {
  isAuthorized: boolean;
  email: string;
  role: AdminRoleValue | null;
  permissions: string[];
  isReadOnly?: boolean;
  idToken?: string;
}

export async function processTaxSettingsGet(
  authResult: TaxSettingsAuthContext,
  deps?: {
    getTaxSettings?: (idToken?: string) => Promise<PayrollTaxSettings>;
  }
): Promise<{ status: number; body: Record<string, any> }> {
  if (!authResult.isAuthorized || !authResult.idToken) {
    return { status: 401, body: { error: 'Unauthorized: Valid HR Admin authentication required.' } };
  }
  if (!hasTaxSettingsPermission(authResult)) {
    return {
      status: 403,
      body: { error: 'Forbidden: You do not have permission to access Tax & FX Settings.' },
    };
  }
  const loader = deps?.getTaxSettings ?? getPayrollTaxSettingsFromFirestore;
  const settings = await loader(authResult.idToken);
  return { status: 200, body: { success: true, settings } };
}

export async function processTaxSettingsSave(
  authResult: TaxSettingsAuthContext,
  rawBody: unknown,
  deps?: {
    saveTaxSettings?: (settings: PayrollTaxSettings, idToken: string) => Promise<PayrollTaxSettings>;
    saveAuditLog?: (action: string, details: string, email: string, idToken?: string) => Promise<boolean>;
  }
): Promise<{ status: number; body: Record<string, any> }> {
  if (!authResult.isAuthorized || !authResult.idToken) {
    return { status: 401, body: { error: 'Unauthorized: Valid HR Admin authentication required.' } };
  }
  if (!hasTaxSettingsPermission(authResult)) {
    return {
      status: 403,
      body: { error: 'Forbidden: You do not have permission to modify Tax & FX Settings.' },
    };
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { status: 400, body: { error: 'Invalid payroll tax settings payload.' } };
  }
  const candidate = rawBody as Partial<PayrollTaxSettings>;
  if (
    candidate.exchangeRateKhr !== undefined &&
    (typeof candidate.exchangeRateKhr !== 'number' ||
      !Number.isFinite(candidate.exchangeRateKhr) ||
      candidate.exchangeRateKhr <= 0)
  ) {
    return { status: 400, body: { error: 'Exchange rate (USD to KHR) must be greater than 0.' } };
  }

  const normalized = normalizePayrollTaxSettings(candidate);
  const validation = validatePayrollTaxSettings(normalized);
  if (!validation.valid) {
    return { status: 400, body: { error: validation.errors[0] || 'Invalid payroll tax settings.' } };
  }

  const nowIso = new Date().toISOString();
  const payload: PayrollTaxSettings = {
    ...normalized,
    id: 'payrollTaxSettings',
    updatedDate: nowIso,
    updatedBy: authResult.email,
  };

  const saver = deps?.saveTaxSettings ?? savePayrollTaxSettingsToFirestore;
  const saved = await saver(payload, authResult.idToken);

  const auditSaver = deps?.saveAuditLog ?? saveAuditLogToFirestore;
  await auditSaver(
    'payroll_tax_settings_updated',
    `Updated Payroll Tax & Exchange Rate Settings (1 USD = ${saved.exchangeRateKhr.toLocaleString()} KHR, Tax ${saved.salaryTaxEnabled ? 'Enabled' : 'Disabled'}, Social Security ${saved.socialSecurity.enabled ? 'Enabled' : 'Disabled'})`,
    authResult.email,
    authResult.idToken
  ).catch(() => false);

  return { status: 200, body: { success: true, settings: saved } };
}

app.get('/api/tax-settings', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    const result = await processTaxSettingsGet(authResult);
    res.status(result.status).json(result.body);
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to retrieve Tax & FX Settings' });
  }
});

app.post('/api/tax-settings', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    const result = await processTaxSettingsSave(authResult, req.body);
    res.status(result.status).json(result.body);
  } catch (err: any) {
    const message = sanitizeTelegramLog(err) || 'Failed to save Tax & FX Settings';
    const isForbidden = /403|PERMISSION_DENIED|Forbidden/i.test(message);
    res.status(isForbidden ? 403 : 500).json({ error: message });
  }
});

/**
 * GET /api/payroll/confirmations
 * Retrieves confirmed and disputed salary records from server cache for real-time CMS synchronization.
 */
app.get('/api/payroll/confirmations', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }

    const monthId = req.query.monthId as string | undefined;
    const cache = readServerRecordsCache();
    const confirmationsCache = readServerConfirmationsCache();

    const byRecordId = new Map<string, any>();

    for (const r of Object.values(cache)) {
      if (
        (!monthId || r.payrollMonth === monthId) &&
        (r.confirmationStatus === 'confirmed' || r.confirmationStatus === 'disputed')
      ) {
        byRecordId.set(r.payrollRecordId, {
          payrollRecordId: r.payrollRecordId,
          employeeId: r.employeeId,
          payrollMonth: r.payrollMonth,
          confirmationStatus: r.confirmationStatus,
          confirmedAt: r.confirmedAt,
          confirmedByChatId: r.confirmedByChatId,
          disputeRemark: r.disputeRemark,
          disputedAt: r.disputedAt,
        });
      }
    }

    for (const conf of Object.values(confirmationsCache)) {
      const rec = cache[conf.payrollRecordId];
      const recMonth = rec?.payrollMonth || (conf.payrollRecordId.includes('_') ? conf.payrollRecordId.split('_')[0] : '');
      if ((!monthId || recMonth === monthId) && conf.status === 'confirmed' && !byRecordId.has(conf.payrollRecordId)) {
        byRecordId.set(conf.payrollRecordId, {
          payrollRecordId: conf.payrollRecordId,
          employeeId: conf.employeeId,
          payrollMonth: recMonth,
          confirmationStatus: 'confirmed',
          confirmedAt: conf.confirmedAt,
          confirmedByChatId: conf.telegramChatId,
        });
      }
    }

    const confirmations = Array.from(byRecordId.values());

    res.json({
      success: true,
      monthId: monthId || 'all',
      count: confirmations.length,
      confirmations,
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to fetch confirmations' });
  }
});

/**
 * POST /api/telegram/webhook/setup
 * Super Admin ONLY: Manually registers or updates the Telegram webhook with Telegram servers.
 */
app.post('/api/telegram/webhook/setup', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }
    if (authResult.role !== 'superadmin') {
      res.status(403).json({ error: 'Forbidden: Only Super Admins can configure webhooks.' });
      return;
    }

    const token = await resolveBotToken(undefined, authResult.idToken);
    if (!token) {
      res.status(400).json({ error: 'Telegram Bot Token is not configured' });
      return;
    }
    const result = await syncTelegramWebhook(token);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to setup webhook' });
  }
});

/**
 * POST /api/telegram/webhook/delete
 * Super Admin ONLY: Removes Telegram webhook to allow fallback polling mode.
 */
app.post('/api/telegram/webhook/delete', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }
    if (authResult.role !== 'superadmin') {
      res.status(403).json({ error: 'Forbidden: Only Super Admins can modify webhook mode.' });
      return;
    }

    const token = await resolveBotToken(undefined, authResult.idToken);
    if (!token) {
      res.status(400).json({ error: 'Telegram Bot Token is not configured' });
      return;
    }
    const delRes = await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`);
    const delData = await delRes.json();
    cachedWebhookActive = false;
    lastCheckedWebhookTime = Date.now();
    res.json({
      success: delData.ok,
      message: delData.ok ? 'Webhook removed. Polling mode activated.' : delData.description,
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to delete webhook' });
  }
});

/**
 * POST /api/telegram/test-welcome
 * Super Admin ONLY: Diagnostic endpoint to test sending the Khmer welcome message & 2 buttons to a Chat ID.
 */
app.post('/api/telegram/test-welcome', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }
    if (authResult.role !== 'superadmin') {
      res.status(403).json({ error: 'Forbidden: Only Super Admins can run bot diagnostics.' });
      return;
    }

    const { chatId } = req.body;
    if (!chatId) {
      res.status(400).json({ error: 'chatId is required' });
      return;
    }
    const token = await resolveBotToken(undefined, authResult.idToken);
    if (!token) {
      res.status(400).json({ error: 'Telegram Bot Token is not configured' });
      return;
    }
    const hrContact = await getHrContactSettings(authResult.idToken);
    const welcomeHtml = buildWelcomeMessageHtml(String(chatId));
    const welcomeKeyboard = buildWelcomeInlineKeyboard(String(chatId), hrContact);
    const sendRes = await sendTelegramMessage(token, String(chatId), welcomeHtml, welcomeKeyboard, 'HTML');
    res.json({
      sent: sendRes.ok,
      chatId,
      welcomeMessage: buildWelcomeMessage(String(chatId)),
      inlineButtons: welcomeKeyboard.inline_keyboard,
      telegramResponse: sendRes,
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to send test welcome message' });
  }
});

/**
 * POST /api/payroll/sync
 * Synchronizes payroll records and employee mappings from CMS frontend to server and Firestore.
 */
app.post('/api/payroll/sync', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }

    const { monthId, records, employees, cacheOnly, warmAllMonths } = req.body;
    const isReadOnlyFirestoreWarmup = cacheOnly === true && warmAllMonths === true;

    const isReadOnlyRole = authResult.role === 'viewer' || Boolean(authResult.isReadOnly);
    if (isReadOnlyRole && !isReadOnlyFirestoreWarmup) {
      res.status(403).json({ error: 'Forbidden: Read-only role cannot modify payroll data.' });
      return;
    }

    const idToken = authResult.idToken;
    let savedRecords = 0;
    let savedEmployees = 0;
    let hydratedFromFirestore = 0;

    if (!isReadOnlyRole && Array.isArray(records) && records.length > 0) {
      const reconciledRecords: PayrollRecord[] = records.map((r: PayrollRecord) => {
        const cleanAllowances = sanitizeCustomSalaryItems(r.customAllowances, {
          existingItems: r.customAllowances,
        });
        const cleanDeductions = sanitizeCustomSalaryItems(r.customDeductions, {
          existingItems: r.customDeductions,
        });
        const cleanOvertime = sanitizeOvertimeRecords(r.overtimeRecords, {
          existingItems: r.overtimeRecords,
        });
        const calc = calculatePayrollBreakdown(r.salaryFields, {
          customAllowances: cleanAllowances,
          customDeductions: cleanDeductions,
          overtimeRecords: cleanOvertime,
          fallbackNetSalary: r.netSalary,
        });
        return {
          ...r,
          netSalary: calc.netSalary,
          salaryFields: calc.salaryFields,
          customAllowances: calc.customAllowances,
          customDeductions: calc.customDeductions,
          overtimeRecords: calc.overtimeRecords,
        };
      });

      writeServerRecordsCache(reconciledRecords);
      for (const r of reconciledRecords) {
        if (idToken && !cacheOnly) {
          await savePayrollRecordToFirestore(r, idToken);
        }
        savedRecords++;
      }
    }

    if (!isReadOnlyRole && Array.isArray(employees) && employees.length > 0) {
      writeServerEmployeesCache(employees);
      for (const e of employees) {
        if (idToken && !cacheOnly) {
          await saveEmployeeToFirestore(e, idToken);
        }
        savedEmployees++;
      }
    }

    // Hydrate all payroll months & employees from authoritative Firestore into server disk cache
    // so Telegram callbacks for any month (not only the currently viewed month) resolve cleanly.
    if (warmAllMonths === true && idToken) {
      const [allFsRecords, allFsEmployees] = await Promise.all([
        getAllPayrollRecordsFromFirestore(idToken),
        getEmployeesFromFirestore(idToken),
      ]);
      hydratedFromFirestore = allFsRecords.length;
      if (savedEmployees === 0) {
        savedEmployees = allFsEmployees.length;
      }
    }

    res.json({
      success: true,
      monthId,
      syncedRecords: savedRecords,
      syncedEmployees: savedEmployees,
      hydratedFromFirestore,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to sync payroll data' });
  }
});

export interface AuthoritativeSaveDeps {
  getExistingRecord?: (recordId: string) => Promise<PayrollRecord | null>;
  getEmployeeById?: (employeeId: string) => Promise<Employee | null>;
  saveRecord?: (record: PayrollRecord, allowDowngrade?: boolean) => Promise<boolean>;
  getMonthRecords?: (monthId: string) => Promise<PayrollRecord[]>;
  syncMonthTotals?: (monthId: string, count: number, totalAmount: number) => Promise<boolean>;
  saveAuditLog?: (action: string, details: string, adminEmail: string) => Promise<boolean>;
}

/**
 * Authoritative server-side payroll save & salary recalculation handler.
 * - Rejects unauthorized users (requires superadmin or 'payroll' permission).
 * - Blocks edits to confirmed or locked records unless unlockForCorrection === true with unlockReason.
 * - Ignores any client-submitted calculated totals and computes totals server-side.
 * - Preserves read-only employee profile fields and records audit logs.
 */
export async function processPayrollRecordSave(
  params: {
    recordId: string;
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    isReadOnly?: boolean;
    body: {
      payrollMonth?: string;
      employeeId?: string;
      salaryFields?: Record<string, string | number | null>;
      customAllowances?: unknown;
      customDeductions?: unknown;
      overtimeRecords?: unknown;
      taxSnapshot?: unknown;
      telegramUsername?: string;
      telegramChatId?: string;
      confirmationStatus?: PayrollRecord['confirmationStatus'];
      disputeRemark?: string;
      unlockForCorrection?: boolean;
      unlockReason?: string;
      // Legacy fallback payload if record not yet cached server-side
      baseRecord?: Partial<PayrollRecord>;
    };
  },
  deps?: AuthoritativeSaveDeps
): Promise<{
  status: number;
  ok: boolean;
  error?: string;
  record?: PayrollRecord;
  auditDetails?: string;
}> {
  const { recordId, adminEmail, role, permissions, body } = params;
  if (role === 'viewer' || params.isReadOnly || (role !== 'superadmin' && !permissions.includes('payroll'))) {
    return {
      status: 403,
      ok: false,
      error: 'Forbidden: Your account does not have permission to edit payroll records.',
    };
  }
  if (!recordId || !recordId.trim()) {
    return { status: 400, ok: false, error: 'recordId is required.' };
  }

  const getExisting =
    deps?.getExistingRecord ??
    (async (id: string) => {
      const cached = readServerRecordsCache();
      return cached[id] || null;
    });
  const saveRec =
    deps?.saveRecord ??
    (async (rec: PayrollRecord, allowDowngrade?: boolean) => {
      writeServerRecordsCache([rec], Boolean(allowDowngrade));
      return true;
    });
  const saveAudit = deps?.saveAuditLog ?? (async () => true);

  const existing = (await getExisting(recordId)) || (body.baseRecord ? ({
    id: recordId,
    payrollRecordId: recordId,
    employeeId: body.employeeId || body.baseRecord.employeeId || '',
    payrollMonth: body.payrollMonth || body.baseRecord.payrollMonth || '',
    employeeName: body.baseRecord.employeeName || '',
    position: body.baseRecord.position || body.baseRecord.department || 'Staff',
    department: body.baseRecord.department || body.baseRecord.position || 'Staff',
    telegramUsername: body.baseRecord.telegramUsername || '',
    telegramChatId: body.baseRecord.telegramChatId || '',
    telegramBindingStatus: body.baseRecord.telegramBindingStatus || 'not_registered',
    netSalary: body.baseRecord.netSalary ?? 0,
    salaryFields: body.baseRecord.salaryFields || {},
    customAllowances: body.baseRecord.customAllowances || [],
    customDeductions: body.baseRecord.customDeductions || [],
    overtimeRecords: body.baseRecord.overtimeRecords || [],
    ...(body.baseRecord.taxSnapshot ? { taxSnapshot: sanitizePayrollTaxSnapshot(body.baseRecord.taxSnapshot) } : {}),
    messageStatus: body.baseRecord.messageStatus || 'not_sent',
    confirmationStatus: body.baseRecord.confirmationStatus || 'pending',
    confirmedAt: body.baseRecord.confirmedAt,
    confirmedByChatId: body.baseRecord.confirmedByChatId,
    createdDate: body.baseRecord.createdDate || new Date().toISOString(),
    updatedDate: body.baseRecord.updatedDate || new Date().toISOString(),
  } as PayrollRecord) : null);

  if (!existing) {
    return { status: 404, ok: false, error: `Payroll record '${recordId}' not found.` };
  }

  const isCurrentlyLocked =
    existing.confirmationStatus === 'confirmed' || existing.confirmationStatus === 'locked';
  const cleanUnlockReason = String(body.unlockReason || '').trim();

  if (isCurrentlyLocked) {
    if (!body.unlockForCorrection || !cleanUnlockReason) {
      return {
        status: 409,
        ok: false,
        error:
          'Payroll record is locked because the employee already confirmed or HR locked it. Unlock the record with a valid reason before editing.',
      };
    }
  }

  // Validate and sanitize custom allowances, deductions, and overtime records strictly
  let cleanCustomAllowances = existing.customAllowances || [];
  let cleanCustomDeductions = existing.customDeductions || [];
  let cleanOvertimeRecords = existing.overtimeRecords || [];
  const nowIso = new Date().toISOString();

  try {
    if (body.customAllowances !== undefined) {
      cleanCustomAllowances = sanitizeCustomSalaryItems(body.customAllowances, {
        existingItems: existing.customAllowances,
        nowIso,
        strict: true,
      });
    }
    if (body.customDeductions !== undefined) {
      cleanCustomDeductions = sanitizeCustomSalaryItems(body.customDeductions, {
        existingItems: existing.customDeductions,
        nowIso,
        strict: true,
      });
    }
    if (body.overtimeRecords !== undefined) {
      cleanOvertimeRecords = sanitizeOvertimeRecords(body.overtimeRecords, {
        existingItems: existing.overtimeRecords,
        nowIso,
        strict: true,
      });
    }
  } catch (err: any) {
    return {
      status: 400,
      ok: false,
      error: err?.message || 'Invalid custom allowance, deduction, or overtime item.',
    };
  }

  // Strip any client-supplied calculated totals or forged profile read-only overrides
  const sanitizedSalaryFields: Record<string, string | number | null> = {
    ...(existing.salaryFields || {}),
  };
  if (body.salaryFields && typeof body.salaryFields === 'object') {
    for (const [k, v] of Object.entries(body.salaryFields)) {
      if (CALCULATED_READONLY_KEYS.has(k) || PROFILE_READONLY_KEYS.has(k) || k === 'Net Pay') {
        continue;
      }
      sanitizedSalaryFields[k] = v;
    }
  }

  const empId = existing.employeeId || body.employeeId || '';
  const empProfile = deps?.getEmployeeById ? await deps.getEmployeeById(empId) : null;

  const calculated = calculatePayrollBreakdown(sanitizedSalaryFields, {
    employee: empProfile || {
      employeeName: existing.employeeName,
      position: existing.position,
      department: existing.department,
    },
    customAllowances: cleanCustomAllowances,
    customDeductions: cleanCustomDeductions,
    overtimeRecords: cleanOvertimeRecords,
    forceCalculateTotals: true,
  });

  if (calculated.calculationBlocked) {
    return {
      status: 400,
      ok: false,
      error:
        calculated.calculationBlockReason ||
        'Invalid attendance values. Please correct Expected Attendance and Actual Attendance.',
    };
  }

  const nextChatId =
    body.telegramChatId !== undefined ? String(body.telegramChatId).trim() : existing.telegramChatId || '';
  const nextUsername =
    body.telegramUsername !== undefined
      ? String(body.telegramUsername).trim()
      : existing.telegramUsername || '';
  const nextBindingStatus = getTelegramBindingStatus(nextChatId);

  let nextConfStatus: PayrollRecord['confirmationStatus'] =
    body.confirmationStatus || existing.confirmationStatus || 'pending';
  if (isCurrentlyLocked && body.unlockForCorrection) {
    nextConfStatus = body.confirmationStatus === 'locked' ? 'locked' : 'pending';
  }

  const cleanTaxSnapshot =
    body.taxSnapshot !== undefined
      ? sanitizePayrollTaxSnapshot(body.taxSnapshot)
      : existing.taxSnapshot;

  const savedRecord: PayrollRecord = {
    ...existing,
    payrollRecordId: recordId,
    employeeName: empProfile?.employeeName || existing.employeeName,
    position: empProfile?.position || empProfile?.department || existing.position || 'Staff',
    department: empProfile?.department || empProfile?.position || existing.department || 'Staff',
    telegramUsername: nextUsername,
    telegramChatId: nextChatId,
    telegramBindingStatus: nextBindingStatus,
    netSalary: calculated.netSalary,
    salaryFields: calculated.salaryFields,
    customAllowances: calculated.customAllowances,
    customDeductions: calculated.customDeductions,
    overtimeRecords: calculated.overtimeRecords,
    ...(existing.leaveSummary ? { leaveSummary: existing.leaveSummary } : {}),
    ...(cleanTaxSnapshot ? { taxSnapshot: cleanTaxSnapshot } : {}),
    confirmationStatus: nextConfStatus,
    disputeRemark:
      nextConfStatus === 'disputed'
        ? body.disputeRemark !== undefined
          ? body.disputeRemark
          : existing.disputeRemark
        : undefined,
    unlockedAt: isCurrentlyLocked && body.unlockForCorrection ? nowIso : existing.unlockedAt,
    unlockedBy: isCurrentlyLocked && body.unlockForCorrection ? adminEmail : existing.unlockedBy,
    unlockReason:
      isCurrentlyLocked && body.unlockForCorrection ? cleanUnlockReason : existing.unlockReason,
    updatedDate: nowIso,
  };

  const allowDowngrade = Boolean(isCurrentlyLocked && body.unlockForCorrection);
  const persisted = await saveRec(savedRecord, allowDowngrade);
  if (!persisted) {
    return { status: 500, ok: false, error: 'Failed to persist payroll record.' };
  }

  if (deps?.getMonthRecords && deps?.syncMonthTotals && savedRecord.payrollMonth) {
    try {
      const monthRecs = await deps.getMonthRecords(savedRecord.payrollMonth);
      const mergedMap = new Map<string, PayrollRecord>();
      for (const mr of monthRecs) {
        mergedMap.set(mr.payrollRecordId || mr.id || `${mr.payrollMonth}_${mr.employeeId}`, mr);
      }
      mergedMap.set(recordId, savedRecord);
      const allMonthRecs = Array.from(mergedMap.values());
      const totalAmount =
        Math.round(allMonthRecs.reduce((sum, r) => sum + (r.netSalary || 0), 0) * 100) / 100;
      await deps.syncMonthTotals(savedRecord.payrollMonth, allMonthRecs.length, totalAmount);
    } catch (syncErr) {
      console.warn('[Payroll Save] Non-blocking month summary sync warning:', syncErr);
    }
  }

  const auditDetails = buildPayrollAuditDiff(existing, savedRecord, adminEmail, nowIso);
  await saveAudit('payroll_record_updated', auditDetails, adminEmail);

  return {
    status: 200,
    ok: true,
    record: savedRecord,
    auditDetails,
  };
}

/**
 * Unlocks a confirmed or locked payroll record for authorized HR correction,
 * preserving the confirmation audit trail.
 */
export async function processPayrollRecordUnlock(
  params: {
    recordId: string;
    reason: string;
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    isReadOnly?: boolean;
    baseRecord?: Partial<PayrollRecord>;
  },
  deps?: AuthoritativeSaveDeps
): Promise<{
  status: number;
  ok: boolean;
  error?: string;
  record?: PayrollRecord;
  auditDetails?: string;
}> {
  const { recordId, reason, adminEmail, role, permissions, baseRecord } = params;
  if (role === 'viewer' || params.isReadOnly || (role !== 'superadmin' && !permissions.includes('payroll'))) {
    return {
      status: 403,
      ok: false,
      error: 'Forbidden: Your account does not have permission to unlock payroll records.',
    };
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    return { status: 400, ok: false, error: 'An unlock reason is required to unlock a payroll record.' };
  }

  const getExisting =
    deps?.getExistingRecord ??
    (async (id: string) => {
      const cached = readServerRecordsCache();
      return cached[id] || null;
    });
  const saveRec =
    deps?.saveRecord ??
    (async (rec: PayrollRecord, allowDowngrade?: boolean) => {
      writeServerRecordsCache([rec], Boolean(allowDowngrade));
      return true;
    });
  const saveAudit = deps?.saveAuditLog ?? (async () => true);

  const existing = (await getExisting(recordId)) || (baseRecord ? ({
    id: recordId,
    payrollRecordId: recordId,
    employeeId: baseRecord.employeeId || '',
    payrollMonth: baseRecord.payrollMonth || '',
    employeeName: baseRecord.employeeName || '',
    position: baseRecord.position || 'Staff',
    telegramChatId: baseRecord.telegramChatId || '',
    netSalary: baseRecord.netSalary ?? 0,
    salaryFields: baseRecord.salaryFields || {},
    customAllowances: baseRecord.customAllowances || [],
    customDeductions: baseRecord.customDeductions || [],
    overtimeRecords: baseRecord.overtimeRecords || [],
    messageStatus: baseRecord.messageStatus || 'not_sent',
    confirmationStatus: baseRecord.confirmationStatus || 'confirmed',
    confirmedAt: baseRecord.confirmedAt,
    confirmedByChatId: baseRecord.confirmedByChatId,
    createdDate: baseRecord.createdDate || new Date().toISOString(),
    updatedDate: baseRecord.updatedDate || new Date().toISOString(),
  } as PayrollRecord) : null);

  if (!existing) {
    return { status: 404, ok: false, error: `Payroll record '${recordId}' not found.` };
  }

  const nowIso = new Date().toISOString();
  const prevStatus = existing.confirmationStatus;
  const unlockedRecord: PayrollRecord = {
    ...existing,
    payrollRecordId: recordId,
    confirmationStatus: 'pending',
    unlockedAt: nowIso,
    unlockedBy: adminEmail,
    unlockReason: cleanReason,
    updatedDate: nowIso,
  };

  const persisted = await saveRec(unlockedRecord, true);
  if (!persisted) {
    return { status: 500, ok: false, error: 'Failed to unlock payroll record.' };
  }

  const auditDetails = `Unlocked payroll record ${existing.employeeId} (${existing.payrollMonth}) by ${adminEmail} at ${nowIso} | Previous status: ${prevStatus}${existing.confirmedAt ? ` (confirmedAt: ${existing.confirmedAt})` : ''} | Reason: ${cleanReason}`;
  await saveAudit('payroll_record_unlocked', auditDetails, adminEmail);

  return {
    status: 200,
    ok: true,
    record: unlockedRecord,
    auditDetails,
  };
}

/**
 * POST /api/payroll/record/save
 * Authenticated HR Admin endpoint for saving payroll breakdown changes with
 * strict backend recalculation, custom item validation, and confirmation locking.
 */
app.post('/api/payroll/record/save', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized || !authResult.idToken) {
      res.status(401).json({
        error: authResult.reason
          ? `Unauthorized: ${authResult.reason}`
          : 'Unauthorized: Valid HR Admin authentication required.',
      });
      return;
    }

    const idToken = authResult.idToken;
    const recordId = String(req.body?.recordId || '').trim();
    const result = await processPayrollRecordSave(
      {
        recordId,
        adminEmail: authResult.email,
        role: authResult.role,
        permissions: authResult.permissions,
        isReadOnly: authResult.isReadOnly,
        body: req.body || {},
      },
      {
        getExistingRecord: async (id) => {
          const fsRec = await getPayrollRecordFromFirestore(id, idToken);
          if (fsRec) return fsRec;
          return readServerRecordsCache()[id] || null;
        },
        getEmployeeById: async (empId) => {
          const allEmps = await getEmployeesFromFirestore(idToken);
          return allEmps.find((e) => e.employeeId.toUpperCase() === empId.toUpperCase()) || null;
        },
        saveRecord: async (rec, allowDowngrade) => {
          const ok = await savePayrollRecordToFirestore(rec, idToken);
          if (ok && allowDowngrade) {
            writeServerRecordsCache([rec], true);
          }
          return ok;
        },
        getMonthRecords: async (monthId) => getPayrollRecordsByMonthFromFirestore(monthId, idToken),
        syncMonthTotals: async (monthId, count, totalAmount) =>
          syncPayrollMonthTotalsInFirestore(monthId, count, totalAmount, idToken),
        saveAuditLog: async (action, details, actor) =>
          saveAuditLogToFirestore(action, details, actor, idToken),
      }
    );

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json({
      success: true,
      record: result.record,
      auditDetails: result.auditDetails,
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to save payroll record.' });
  }
});

// In-memory concurrency guard keyed by `${monthId}__${employeeId.toUpperCase()}` to prevent
// simultaneous double-creation race conditions across concurrent Admin requests.
const inFlightPayrollCreateKeys = new Set<string>();

export interface PayrollRecordCreateDeps {
  getExistingRecord: (recordId: string) => Promise<PayrollRecord | null>;
  createRecordIfNotExists: (
    record: PayrollRecord
  ) => Promise<{ ok: boolean; alreadyExists?: boolean; error?: string }>;
  getMonthRecords: (monthId: string) => Promise<PayrollRecord[]>;
  syncMonthTotals: (monthId: string, totalEmployees: number, totalAmount: number) => Promise<boolean>;
  saveAuditLog: (action: string, details: string, adminEmail: string) => Promise<boolean>;
}

/**
 * Authoritative backend handler for creating one or more new payroll records in a month.
 * Enforces unique (Employee ID + Payroll Month), rejects duplicates without overwriting,
 * and prevents simultaneous Admin race conditions.
 */
export async function processPayrollRecordCreate(
  params: {
    monthId: string;
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions?: string[];
    isReadOnly?: boolean;
    records: PayrollRecord[];
    nowIso?: string;
  },
  deps: PayrollRecordCreateDeps
): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  duplicateEmployeeIds?: string[];
  records?: PayrollRecord[];
}> {
  const { monthId, adminEmail, role, permissions = [], records } = params;
  const cleanMonth = String(monthId || '').trim();
  const canEdit =
    role === 'superadmin' || (role !== 'viewer' && !params.isReadOnly && permissions.includes('payroll'));
  if (!canEdit) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Your account does not have permission to add payroll records.',
    };
  }

  if (!cleanMonth) {
    return { ok: false, status: 400, error: 'Missing required payroll month ID.' };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, status: 400, error: 'At least one employee payroll record is required.' };
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const normalizedBatch: PayrollRecord[] = [];
  const seenEmpIds = new Set<string>();
  const batchDuplicates: string[] = [];

  for (const raw of records) {
    const cleanEmpId = String(raw?.employeeId || '').trim();
    if (!cleanEmpId) {
      return { ok: false, status: 400, error: 'Every payroll record must include an Employee ID.' };
    }
    const normKey = cleanEmpId.toUpperCase();
    if (seenEmpIds.has(normKey)) {
      batchDuplicates.push(cleanEmpId);
      continue;
    }
    seenEmpIds.add(normKey);

    const recId = `${cleanMonth}_${cleanEmpId}`;
    normalizedBatch.push({
      ...raw,
      id: recId,
      payrollRecordId: recId,
      employeeId: cleanEmpId,
      payrollMonth: cleanMonth,
      messageStatus: 'not_sent',
      confirmationStatus: 'pending',
      createdDate: raw.createdDate || nowIso,
      updatedDate: nowIso,
    });
  }

  if (batchDuplicates.length > 0) {
    return {
      ok: false,
      status: 409,
      duplicateEmployeeIds: batchDuplicates,
      error: `Duplicate Employee ID(s) in request for ${cleanMonth}: ${batchDuplicates.join(', ')}.`,
    };
  }

  // Acquire composite in-flight locks atomically to prevent concurrent race conditions
  const acquiredKeys: string[] = [];
  const conflictingLockIds: string[] = [];
  for (const rec of normalizedBatch) {
    const lockKey = `${cleanMonth}__${rec.employeeId.toUpperCase()}`;
    if (inFlightPayrollCreateKeys.has(lockKey)) {
      conflictingLockIds.push(rec.employeeId);
    } else {
      inFlightPayrollCreateKeys.add(lockKey);
      acquiredKeys.push(lockKey);
    }
  }

  if (conflictingLockIds.length > 0) {
    for (const k of acquiredKeys) inFlightPayrollCreateKeys.delete(k);
    return {
      ok: false,
      status: 409,
      duplicateEmployeeIds: conflictingLockIds,
      error: `Duplicate payroll record conflict: Employee(s) ${conflictingLockIds.join(', ')} are already being added to ${cleanMonth}.`,
    };
  }

  try {
    // 1. Pre-check all target records so duplicates are rejected cleanly without overwriting
    const existingDuplicateIds: string[] = [];
    for (const rec of normalizedBatch) {
      const existing = await deps.getExistingRecord(rec.payrollRecordId);
      if (existing) {
        existingDuplicateIds.push(rec.employeeId);
      }
    }

    if (existingDuplicateIds.length > 0) {
      return {
        ok: false,
        status: 409,
        duplicateEmployeeIds: existingDuplicateIds,
        error: `Duplicate payroll record rejected: Employee(s) ${existingDuplicateIds.join(', ')} already have a salary record for ${cleanMonth}.`,
      };
    }

    // 2. Atomically create each record with exists=false guard
    const created: PayrollRecord[] = [];
    for (const rec of normalizedBatch) {
      const res = await deps.createRecordIfNotExists(rec);
      if (!res.ok) {
        if (res.alreadyExists) {
          return {
            ok: false,
            status: 409,
            duplicateEmployeeIds: [rec.employeeId],
            error:
              res.error ||
              `Duplicate payroll record rejected: Employee ${rec.employeeId} already has a salary record for ${cleanMonth}.`,
          };
        }
        return {
          ok: false,
          status: 500,
          error: res.error || `Failed to create payroll record for ${rec.employeeId}.`,
        };
      }
      created.push(rec);
    }

    // 3. Synchronize month totals & write audit log
    try {
      const monthRecords = await deps.getMonthRecords(cleanMonth);
      const mergedById = new Map<string, PayrollRecord>();
      for (const r of monthRecords) mergedById.set(r.payrollRecordId, r);
      for (const r of created) mergedById.set(r.payrollRecordId, r);
      const allMonthRecs = Array.from(mergedById.values());
      const totalAmount =
        Math.round(allMonthRecs.reduce((sum, r) => sum + (r.netSalary || 0), 0) * 100) / 100;
      await deps.syncMonthTotals(cleanMonth, allMonthRecs.length, totalAmount);
    } catch {
      // Non-blocking summary sync
    }

    await deps.saveAuditLog(
      'payroll_record_added',
      `Added ${created.length} salary record(s) for ${cleanMonth} (${created.map((r) => r.employeeId).join(', ')}) by ${adminEmail}`,
      adminEmail
    );

    return { ok: true, status: 200, records: created };
  } finally {
    for (const k of acquiredKeys) {
      inFlightPayrollCreateKeys.delete(k);
    }
  }
}

/**
 * POST /api/payroll/record/create
 * Authenticated HR Admin endpoint for adding one or more new salary records for a month,
 * with strict backend duplicate validation and concurrent race-condition protection.
 */
app.post('/api/payroll/record/create', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized || !authResult.idToken) {
      res.status(401).json({
        error: authResult.reason
          ? `Unauthorized: ${authResult.reason}`
          : 'Unauthorized: Valid HR Admin authentication required.',
      });
      return;
    }

    const idToken = authResult.idToken;
    const monthId = String(req.body?.monthId || '').trim();
    const records = Array.isArray(req.body?.records) ? (req.body.records as PayrollRecord[]) : [];

    const result = await processPayrollRecordCreate(
      {
        monthId,
        adminEmail: authResult.email,
        role: authResult.role,
        permissions: authResult.permissions,
        isReadOnly: authResult.isReadOnly,
        records,
      },
      {
        getExistingRecord: async (id) => {
          const fsRec = await getPayrollRecordFromFirestore(id, idToken);
          return fsRec;
        },
        createRecordIfNotExists: async (rec) =>
          createPayrollRecordIfNotExistsInFirestore(rec, idToken),
        getMonthRecords: async (mId) => getPayrollRecordsByMonthFromFirestore(mId, idToken),
        syncMonthTotals: async (mId, count, totalAmount) =>
          syncPayrollMonthTotalsInFirestore(mId, count, totalAmount, idToken),
        saveAuditLog: async (action, details, actor) =>
          saveAuditLogToFirestore(action, details, actor, idToken),
      }
    );

    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        duplicateEmployeeIds: result.duplicateEmployeeIds,
      });
      return;
    }

    res.json({
      success: true,
      records: result.records,
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to add salary record(s).' });
  }
});

/**
 * POST /api/payroll/record/unlock
 * Authenticated HR Admin endpoint to unlock a confirmed/locked payroll record for correction.
 */
app.post('/api/payroll/record/unlock', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized || !authResult.idToken) {
      res.status(401).json({
        error: authResult.reason
          ? `Unauthorized: ${authResult.reason}`
          : 'Unauthorized: Valid HR Admin authentication required.',
      });
      return;
    }

    const idToken = authResult.idToken;
    const recordId = String(req.body?.recordId || '').trim();
    const reason = String(req.body?.reason || '').trim();
    const result = await processPayrollRecordUnlock(
      {
        recordId,
        reason,
        adminEmail: authResult.email,
        role: authResult.role,
        permissions: authResult.permissions,
        isReadOnly: authResult.isReadOnly,
        baseRecord: req.body?.baseRecord,
      },
      {
        getExistingRecord: async (id) => {
          const fsRec = await getPayrollRecordFromFirestore(id, idToken);
          if (fsRec) return fsRec;
          return readServerRecordsCache()[id] || null;
        },
        saveRecord: async (rec, allowDowngrade) => {
          const ok = await savePayrollRecordToFirestore(rec, idToken);
          if (ok && allowDowngrade) {
            writeServerRecordsCache([rec], true);
          }
          return ok;
        },
        saveAuditLog: async (action, details, actor) =>
          saveAuditLogToFirestore(action, details, actor, idToken),
      }
    );

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json({
      success: true,
      record: result.record,
      auditDetails: result.auditDetails,
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to unlock payroll record.' });
  }
});

/**
 * POST /api/payroll/dry-run
 * Safe dry-run testing endpoint that validates data flow and message preview
 * without sending real Telegram messages or mutating Firestore delivery records.
 */
app.post('/api/payroll/dry-run', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }

    const { monthId, employeeId, recordId, recordsPayload, employeesPayload } = req.body;
    if (!monthId) {
      res.status(400).json({ error: 'Month ID is required (e.g. 2026-12)' });
      return;
    }

    const idToken = authResult.idToken;

    // 1. Ingest any payload provided
    if (Array.isArray(recordsPayload) && recordsPayload.length > 0) {
      writeServerRecordsCache(recordsPayload);
    }
    if (Array.isArray(employeesPayload) && employeesPayload.length > 0) {
      writeServerEmployeesCache(employeesPayload);
    }

    // 2. Resolve targeted record
    const targetRecordId = recordId || (employeeId ? `${monthId}_${employeeId}` : undefined);
    let record: PayrollRecord | null = null;

    if (targetRecordId) {
      record = await getPayrollRecordFromFirestore(targetRecordId, idToken);
      if (!record) {
        const cached = readServerRecordsCache();
        record = cached[targetRecordId] || null;
      }
    }

    if (!record && Array.isArray(recordsPayload)) {
      record = recordsPayload.find(r => r.payrollRecordId === targetRecordId || (employeeId && r.employeeId === employeeId)) || null;
    }

    if (!record && employeeId) {
      const monthRecords = await getPayrollRecordsByMonthFromFirestore(monthId, idToken);
      record = monthRecords.find(r => r.employeeId === employeeId) || null;
    }

    if (!record) {
      const cached = Object.values(readServerRecordsCache()).filter(r => r.payrollMonth === monthId);
      record = cached.find(r => !targetRecordId || r.payrollRecordId === targetRecordId || (employeeId && r.employeeId === employeeId)) || null;
    }

    if (!record) {
      res.status(404).json({
        success: false,
        dryRun: true,
        error: `Payroll record not found for Month: ${monthId}, Employee: ${employeeId || 'any'}.`,
        diagnosis: {
          searchedMonthId: monthId,
          searchedEmployeeId: employeeId,
          searchedRecordId: targetRecordId,
          checkedSources: ['Firestore REST', 'Server Disk Cache', 'Client SDK Cache'],
        },
      });
      return;
    }

    // 3. Resolve employee mapping
    const employees = await getEmployeesFromFirestore(idToken);
    const emp = employees.find(e => e.employeeId.toUpperCase() === record!.employeeId.toUpperCase())
      || readServerEmployeesCache().find(e => e.employeeId.toUpperCase() === record!.employeeId.toUpperCase());

    const registeredChatId = (emp?.telegramChatId || record.telegramChatId || '').trim();
    const bindingStatus = getTelegramBindingStatus(registeredChatId);

    // 4. Validate formatting & build preview message
    const netSalaryFormatted = (record.netSalary || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const messagePreview = formatTelegramSalaryNotification(record, { employee: emp });
    const detailsPreview = formatTelegramSalaryDetails(record, undefined, { employee: emp });
    const hrContact = await getHrContactSettings(idToken);
    const inlineButtons = buildSalaryInlineKeyboard(record.payrollRecordId, hrContact, record.confirmationStatus === 'confirmed').inline_keyboard;

    res.json({
      success: true,
      dryRun: true,
      message: 'Dry run completed successfully. No real Telegram messages were sent.',
      verification: {
        monthId: record.payrollMonth,
        employeeId: record.employeeId,
        employeeName: record.employeeName,
        netSalary: record.netSalary,
        netSalaryFormatted: `$${netSalaryFormatted}`,
        telegramUsername: record.telegramUsername || emp?.telegramUsername || 'N/A',
        telegramChatId: registeredChatId || 'N/A',
        bindingStatus,
        isEligibleToSend: bindingStatus === 'registered',
      },
      preview: {
        messageText: messagePreview,
        detailsText: detailsPreview,
        inlineButtons,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Error executing payroll dry-run' });
  }
});

/**
 * POST /api/telegram/send-salary
 * Core function sendPayrollBatch satisfying Sections B, C, E, F, G.
 * Supports verified ID token authorization, dry-run simulation mode,
 * and individual record targeting without requiring whole-month queries.
 */
app.post('/api/telegram/send-salary', async (req: Request, res: Response) => {
  const { monthId, recordIds, adminEmail, botTokenOverride, retryFailedOnly, dryRun, recordsPayload, employeesPayload } = req.body;

  if (!monthId) {
    res.status(400).json({ error: 'Month ID is required' });
    return;
  }

  // 1. Verify Authentication
  const authResult = await authenticateAdminRequest(req);
  if (!authResult.isAuthorized) {
    res.status(401).json({
      error: authResult.reason
        ? `Unauthorized: ${authResult.reason}`
        : 'Unauthorized: Valid Firebase ID Token or Admin Authorization required to dispatch salary messages.',
    });
    return;
  }
  if (
    authResult.role === 'viewer' ||
    authResult.isReadOnly ||
    (authResult.role !== 'superadmin' && !authResult.permissions.includes('telegram_send'))
  ) {
    res.status(403).json({
      error: 'Forbidden: Your HR administrator account does not have permission to send Telegram salary messages.',
    });
    return;
  }
  const idToken = authResult.idToken;

  // 2. Ingest employee directory updates if provided by CMS frontend
  if (Array.isArray(employeesPayload) && employeesPayload.length > 0) {
    writeServerEmployeesCache(employeesPayload);
    if (idToken) {
      Promise.all(employeesPayload.map(e => saveEmployeeToFirestore(e, idToken))).catch(err => {
        console.warn('[SendSalary] Background Firestore employee save warning:', err);
      });
    }
  }

  // 3. Resolve Telegram Bot Token (only Super Admin can supply an override token)
  const effectiveOverride = authResult.role === 'superadmin' ? botTokenOverride : undefined;
  const token = await resolveBotToken(effectiveOverride, idToken);
  if (!token && !dryRun) {
    res.status(400).json({
      error: 'Telegram Bot Token is not configured. Please configure it in Telegram Bot Settings or set TELEGRAM_BOT_TOKEN environment variable.',
    });
    return;
  }

  try {
    let targetRecords: PayrollRecord[] = [];
    const payloadRecords = Array.isArray(recordsPayload) ? recordsPayload : [];
    const payloadMap = new Map<string, PayrollRecord>();
    for (const pr of payloadRecords) {
      const key = pr.payrollRecordId || pr.id || `${pr.payrollMonth}_${pr.employeeId}`;
      payloadMap.set(key, { ...pr, payrollRecordId: key });
    }

    // Helper: merges authoritative Firestore record with fallback client/cache record
    // without letting stale cache falsely mark an undelivered record as 'sent'.
    const resolveAuthoritativeRecord = async (
      recId: string,
      fsRecord: PayrollRecord | null,
      clientRecord: PayrollRecord | undefined,
      cachedRecord: PayrollRecord | undefined
    ): Promise<PayrollRecord> => {
      if (fsRecord) {
        // Firestore is authoritative. If Firestore has an incomplete 'sent' status (no valid message_id),
        // normalize effective state so it will not falsely trigger duplicate prevention.
        const effectiveStatus = getEffectiveMessageStatus(fsRecord);
        const normalized: PayrollRecord = {
          ...(clientRecord || {}),
          ...fsRecord,
          payrollRecordId: fsRecord.payrollRecordId || fsRecord.id || recId,
          messageStatus: effectiveStatus,
        };
        if (effectiveStatus !== 'sent') {
          delete normalized.telegramMessageId;
        }
        return normalized;
      }

      // Record does not exist in Firestore yet: prefer fresh client payload over stale disk cache,
      // and persist the missing record to Firestore if authenticated.
      const base = clientRecord || cachedRecord!;
      const effectiveStatus = getEffectiveMessageStatus(base);
      const resolved: PayrollRecord = {
        ...base,
        payrollRecordId: base.payrollRecordId || base.id || recId,
        messageStatus: effectiveStatus,
      };
      if (effectiveStatus !== 'sent') {
        delete resolved.telegramMessageId;
      }
      if (clientRecord && idToken) {
        await savePayrollRecordToFirestore(resolved, idToken).catch(() => {});
      }
      return resolved;
    };

    // 4. Targeted single/multi record resolution
    if (recordIds && Array.isArray(recordIds) && recordIds.length > 0) {
      const serverCache = readServerRecordsCache();

      for (const recId of recordIds) {
        const fsRecord = idToken ? await getPayrollRecordFromFirestore(recId, idToken) : null;
        const clientRec = payloadMap.get(recId) || payloadRecords.find(
          r => r.payrollRecordId === recId || r.id === recId || (r.payrollMonth === monthId && r.employeeId === recId)
        );
        const cachedRec = serverCache[recId] || Object.values(serverCache).find(
          r => r.payrollRecordId === recId || r.id === recId || (r.payrollMonth === monthId && r.employeeId === recId)
        );

        if (fsRecord || clientRec || cachedRec) {
          const resolved = await resolveAuthoritativeRecord(recId, fsRecord, clientRec, cachedRec);
          targetRecords.push(resolved);
        }
      }

      if (targetRecords.length === 0) {
        res.status(404).json({
          error: `No payroll records found for record ID(s): ${recordIds.join(', ')} in month ${monthId}. Ensure the record is saved to Firestore or synced from the CMS table.`,
          monthId,
          requestedIds: recordIds,
        });
        return;
      }
    } else {
      // 5. Batch month resolution
      const fsMonthRecords = idToken ? await getPayrollRecordsByMonthFromFirestore(monthId, idToken) : [];
      const fsMap = new Map<string, PayrollRecord>();
      for (const fr of fsMonthRecords) {
        const key = fr.payrollRecordId || fr.id || `${fr.payrollMonth}_${fr.employeeId}`;
        fsMap.set(key, { ...fr, payrollRecordId: key });
      }

      const serverCache = readServerRecordsCache();
      const cacheMonthRecords = Object.values(serverCache).filter(r => r.payrollMonth === monthId);

      // Union of Firestore records and any newly added unsynced client records for this month
      const seenIds = new Set<string>();
      for (const [key, fsRec] of fsMap.entries()) {
        seenIds.add(key);
        targetRecords.push(await resolveAuthoritativeRecord(key, fsRec, payloadMap.get(key), serverCache[key]));
      }
      for (const [key, clientRec] of payloadMap.entries()) {
        if (clientRec.payrollMonth === monthId && !seenIds.has(key)) {
          seenIds.add(key);
          targetRecords.push(await resolveAuthoritativeRecord(key, null, clientRec, serverCache[key]));
        }
      }
      if (targetRecords.length === 0) {
        for (const cr of cacheMonthRecords) {
          const key = cr.payrollRecordId || cr.id || `${cr.payrollMonth}_${cr.employeeId}`;
          if (!seenIds.has(key)) {
            seenIds.add(key);
            targetRecords.push(await resolveAuthoritativeRecord(key, null, undefined, cr));
          }
        }
      }

      if (targetRecords.length === 0) {
        res.status(404).json({
          error: `No payroll records found for ${monthId}. Please upload an Excel salary sheet or add records for this month.`,
          monthId,
        });
        return;
      }
    }

    writeServerRecordsCache(targetRecords);

    // 6. Load employees for matching
    const employees = await getEmployeesFromFirestore(idToken);
    const empMap = new Map<string, typeof employees[0]>();
    for (const emp of employees) {
      if (emp.employeeId) empMap.set(emp.employeeId.toUpperCase(), emp);
    }
    const cachedEmps = readServerEmployeesCache();
    for (const emp of cachedEmps) {
      if (emp.employeeId && !empMap.has(emp.employeeId.toUpperCase())) {
        empMap.set(emp.employeeId.toUpperCase(), emp);
      }
    }

    const results: Array<{
      employeeId: string;
      employeeName: string;
      chatId: string;
      status: 'sent' | 'failed' | 'skipped' | 'dry_run_success';
      reason?: string;
      messageId?: number;
      messagePreview?: string;
    }> = [];

    let sentCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let alreadySentCount = 0;
    const hrContact = await getHrContactSettings(idToken);

    for (const rec of targetRecords) {
      const deliveryKey = `${rec.payrollMonth}_${rec.employeeId}_salary_notification`;

      // SHARED DUPLICATE PREVENTION & RETRY ELIGIBILITY:
      // Only blocks when confirmed delivered by Telegram API (status==='sent' && valid message_id && no error).
      // Never blocks not_sent, failed, incomplete, or stale sending records.
      const eligibility = evaluateSendEligibility(rec, {
        monthId,
        retryFailedOnly: Boolean(retryFailedOnly),
        isActivelyDelivering: !dryRun && activeDeliveries.has(deliveryKey),
      });

      if (!eligibility.eligible) {
        if (eligibility.skipReason === 'Already Sent (Duplicate Prevented)') {
          alreadySentCount++;
        }
        skippedCount++;
        results.push({
          employeeId: rec.employeeId,
          employeeName: rec.employeeName,
          chatId: rec.telegramChatId || '',
          status: 'skipped',
          reason: eligibility.skipReason || 'Skipped',
        });
        continue;
      }

      // Match employee & retrieve registered Telegram Chat ID
      const emp = empMap.get(rec.employeeId.toUpperCase());
      const registeredChatId = (emp?.telegramChatId || rec.telegramChatId || '').trim();
      const bindingStatus = getTelegramBindingStatus(registeredChatId);

      // Validate Chat ID
      if (bindingStatus === 'not_registered') {
        skippedCount++;
        results.push({
          employeeId: rec.employeeId,
          employeeName: rec.employeeName,
          chatId: '',
          status: 'skipped',
          reason: 'Missing Telegram Account (Not Registered)',
        });
        continue;
      }

      if (bindingStatus === 'invalid_chat_id') {
        skippedCount++;
        results.push({
          employeeId: rec.employeeId,
          employeeName: rec.employeeName,
          chatId: registeredChatId,
          status: 'skipped',
          reason: 'Invalid Chat ID (Must be private numeric user ID, group chats not allowed)',
        });
        continue;
      }

      // Construct short Khmer-first main notification using saved payroll record
      const netSalaryFormatted = (rec.netSalary || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const messageText = formatTelegramSalaryNotification(rec, { employee: emp });

      const inlineKeyboard = buildSalaryInlineKeyboard(rec.payrollRecordId, hrContact, rec.confirmationStatus === 'confirmed');

      // DRY-RUN MODE: Safe preview without real dispatch or state mutation
      if (dryRun) {
        sentCount++;
        results.push({
          employeeId: rec.employeeId,
          employeeName: rec.employeeName,
          chatId: registeredChatId,
          status: 'dry_run_success',
          reason: `Verified eligible: Bound Chat ID ${registeredChatId}, Net Salary $${netSalaryFormatted}`,
          messagePreview: messageText,
        });
        continue;
      }

      // Mark as sending with guaranteed cleanup so errors never leak lock or stick in 'sending'
      activeDeliveries.add(deliveryKey);
      try {
        await updateDeliveryStatusInFirestore(rec.payrollRecordId, 'sending', registeredChatId, undefined, undefined, idToken);

        // Send private message via Telegram API
        const sendRes = await sendTelegramMessage(token, registeredChatId, messageText, inlineKeyboard);

        // Save result to Firestore via authenticated REST API ONLY after Telegram confirms delivery
        if (sendRes.ok && isValidTelegramMessageId(sendRes.result?.message_id)) {
          sentCount++;
          trackSalaryMessage(rec.payrollRecordId, registeredChatId, 'summary', sendRes.result.message_id);
          const nowIso = new Date().toISOString();
          await updateDeliveryStatusInFirestore(rec.payrollRecordId, 'sent', registeredChatId, sendRes.result.message_id, undefined, idToken);
          await saveMessageLogToFirestore(
            {
              logId: `msg_${monthId}_${rec.employeeId}_${Date.now()}`,
              payrollRecordId: rec.payrollRecordId,
              employeeId: rec.employeeId,
              payrollMonth: monthId,
              telegramChatId: registeredChatId,
              status: 'sent',
              timestamp: nowIso,
            },
            idToken
          );

          results.push({
            employeeId: rec.employeeId,
            employeeName: rec.employeeName,
            chatId: registeredChatId,
            status: 'sent',
            messageId: sendRes.result.message_id,
          });
        } else {
          failedCount++;
          const errorDesc = sendRes.description || 'Failed to send message via Telegram (no valid message_id returned)';
          const nowIso = new Date().toISOString();
          await updateDeliveryStatusInFirestore(rec.payrollRecordId, 'failed', registeredChatId, undefined, errorDesc, idToken);
          await saveMessageLogToFirestore(
            {
              logId: `msg_${monthId}_${rec.employeeId}_${Date.now()}`,
              payrollRecordId: rec.payrollRecordId,
              employeeId: rec.employeeId,
              payrollMonth: monthId,
              telegramChatId: registeredChatId,
              status: 'failed',
              error: errorDesc,
              timestamp: nowIso,
            },
            idToken
          );

          results.push({
            employeeId: rec.employeeId,
            employeeName: rec.employeeName,
            chatId: registeredChatId,
            status: 'failed',
            reason: errorDesc,
          });
        }
      } catch (dispatchErr: any) {
        failedCount++;
        const errorDesc = sanitizeTelegramLog(dispatchErr) || 'Unexpected error during Telegram dispatch';
        await updateDeliveryStatusInFirestore(rec.payrollRecordId, 'failed', registeredChatId, undefined, errorDesc, idToken).catch(() => {});
        results.push({
          employeeId: rec.employeeId,
          employeeName: rec.employeeName,
          chatId: registeredChatId,
          status: 'failed',
          reason: errorDesc,
        });
      } finally {
        activeDeliveries.delete(deliveryKey);
      }

      // Small pacing to avoid Telegram burst rate limits
      await new Promise(r => setTimeout(r, 60));
    }

    if (!dryRun) {
      await saveAuditLogToFirestore(
        'telegram_batch_sent',
        `Sent salary batch for ${monthId}: ${sentCount} sent, ${failedCount} failed, ${skippedCount} skipped`,
        authResult.email || adminEmail || 'admin',
        idToken
      );
    }

    res.json({
      success: true,
      dryRun: !!dryRun,
      monthId,
      total: targetRecords.length,
      sentCount,
      failedCount,
      skippedCount,
      alreadySentCount,
      results,
    });
  } catch (err: any) {
    console.error('Error during batch send:', sanitizeTelegramLog(err));
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Internal server error during payroll batch sending' });
  }
});

let isPollingTickRunning = false;
let lastUpdateId = 0;

/**
 * POST /api/telegram/webhook
 * Public webhook endpoint for Telegram callbacks and messages.
 * Processes the update (with bounded timeout) BEFORE sending HTTP 200 OK
 * so serverless / Cloud Run containers never terminate CPU before the Telegram reply is sent.
 */
app.post('/api/telegram/webhook', async (req: Request, res: Response) => {
  const update = req.body;
  if (update && typeof update === 'object' && update.__webhook_probe === true) {
    res.status(200).json({ ok: true, probe: true });
    return;
  }

  lastWebhookReceivedTime = Date.now();
  cachedWebhookActive = true;
  lastCheckedWebhookTime = Date.now();

  try {
    const token = await resolveBotToken();
    if (!token) {
      console.warn('[Telegram Webhook] Received update but Bot Token is not configured.');
      res.status(200).send('OK');
      return;
    }

    if (update && typeof update === 'object') {
      const uId = update.update_id;
      const fromId = update.message?.chat?.id || update.callback_query?.from?.id || 'unknown';
      const kind = update.callback_query ? 'callback_query' : update.message?.text?.startsWith('/start') ? '/start' : 'message';
      console.log(`[Telegram Webhook] Update ${uId} from chat ${fromId} (${kind})`);

      const timeoutPromise = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000));
      await Promise.race([processTelegramUpdate(update, token), timeoutPromise]);
    }
  } catch (err) {
    console.error('[Telegram Webhook Error]:', sanitizeTelegramLog(err));
  }

  if (!res.headersSent) {
    res.status(200).send('OK');
  }
});

/**
 * POST /api/telegram/sync-updates
 * Manually sync Telegram updates (only when webhook is not active).
 */
app.post('/api/telegram/sync-updates', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Admin authentication required.' });
      return;
    }

    const token = await resolveBotToken(undefined, authResult.idToken);
    if (!token) {
      res.json({ processed: 0, message: 'Bot token not configured' });
      return;
    }

    if (Date.now() - lastWebhookReceivedTime < 120000) {
      res.json({
        processed: 0,
        message: 'Active Telegram webhook was recently active. getUpdates polling is bypassed to prevent duplicate processing.',
      });
      return;
    }

    const webhookActive = await isWebhookActiveOnTelegram(token);
    if (webhookActive) {
      res.json({
        processed: 0,
        message: 'Active Telegram webhook is enabled on Telegram servers. getUpdates polling is disabled to prevent duplicate processing.',
      });
      return;
    }

    if (isPollingTickRunning) {
      res.json({
        processed: 0,
        message: 'Telegram update sync is already in progress.',
      });
      return;
    }

    isPollingTickRunning = true;
    try {
      const pollRes = await fetch(
        `https://api.telegram.org/bot${token}/getUpdates?offset=${lastUpdateId + 1}&limit=20&timeout=0`,
        { signal: AbortSignal.timeout(10000) }
      );
      const pollData = await pollRes.json();

      if (pollData.ok && Array.isArray(pollData.result)) {
        let count = 0;
        for (const update of pollData.result) {
          const updateKey = String(update.update_id ?? '').trim();
          const ok = await processTelegramUpdate(update, token);
          const alreadyDone =
            ok ||
            (updateKey ? inMemoryClaimedUpdateIds.has(updateKey) : false) ||
            (await isTelegramUpdateProcessedInFirestore(update.update_id));
          if (!alreadyDone) {
            // Stop advancing offset on failure so retry can succeed cleanly
            break;
          }
          if (update.update_id >= lastUpdateId) {
            lastUpdateId = update.update_id;
          }
          if (ok) count++;
        }
        res.json({ processed: count });
      } else {
        res.json({ processed: 0, error: pollData.description });
      }
    } finally {
      isPollingTickRunning = false;
    }
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Failed to sync updates' });
  }
});

// ---------------------- LEAVE MANAGEMENT ENGINE & API ENDPOINTS ----------------------

export function hasLeavePermission(
  role: AdminRoleValue | null,
  permissions: string[],
  requiredScope: 'leave_view' | 'leave_requests' | 'leave_approve' | 'leave_adjust' | 'leave_policies' | 'leave_expire'
): boolean {
  if (!role) return false;
  if (role === 'superadmin') return true;
  if (role === 'viewer') {
    return requiredScope === 'leave_view' && (permissions.includes('leave_view') || permissions.length > 0);
  }
  return permissions.includes(requiredScope);
}

export interface LeaveEngineDeps {
  getEmployees?: () => Promise<Employee[]>;
  saveEmployee?: (emp: Employee) => Promise<boolean>;
  getPolicies?: () => Promise<AnnualLeavePolicy[]>;
  savePolicy?: (policy: AnnualLeavePolicy) => Promise<boolean>;
  getBalances?: () => Promise<EmployeeLeaveBalance[]>;
  saveBalance?: (balance: EmployeeLeaveBalance) => Promise<boolean>;
  getPolicyChangeLogs?: () => Promise<LeavePolicyChangeLog[]>;
  savePolicyChangeLog?: (log: LeavePolicyChangeLog) => Promise<boolean>;
  getRequests?: () => Promise<LeaveRequest[]>;
  saveRequest?: (reqItem: LeaveRequest) => Promise<boolean>;
  getTransactions?: () => Promise<LeaveBalanceTransaction[]>;
  saveTransaction?: (tx: LeaveBalanceTransaction) => Promise<boolean>;
  getExpirationRuns?: () => Promise<LeaveExpirationRun[]>;
  saveExpirationRun?: (run: LeaveExpirationRun) => Promise<boolean>;
  getMonthPayrollRecords?: (monthId: string) => Promise<PayrollRecord[]>;
  savePayrollRecord?: (rec: PayrollRecord) => Promise<boolean>;
  syncMonthTotals?: (monthId: string, count: number, totalAmount: number) => Promise<boolean>;
  saveAuditLog?: (action: string, details: string, adminEmail: string) => Promise<boolean>;
  withLock?: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
}

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function makeLeaveId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function applyApprovedLeaveToAffectedPayrolls(
  employeeId: string,
  affectedMonths: string[],
  _allRequests: LeaveRequest[],
  deps: LeaveEngineDeps,
  _adminEmail: string
): Promise<{ updatedRecords: PayrollRecord[]; skippedLockedMonths: string[] }> {
  const updatedRecords: PayrollRecord[] = [];
  const skippedLockedMonths: string[] = [];
  if (!deps.getMonthPayrollRecords || !deps.savePayrollRecord) {
    return { updatedRecords, skippedLockedMonths };
  }

  for (const monthId of affectedMonths) {
    const monthRecs = await deps.getMonthPayrollRecords(monthId);
    const target = monthRecs.find((r) => r.employeeId.toUpperCase() === employeeId.toUpperCase());
    if (!target) continue;

    // Strictly protect confirmed / locked historical payroll records
    if (target.confirmationStatus === 'confirmed' || target.confirmationStatus === 'locked') {
      skippedLockedMonths.push(monthId);
      continue;
    }

    // Annual Leave payroll integration is temporarily disabled: preserve existing payroll attendance & salary untouched.
  }
  return { updatedRecords, skippedLockedMonths };
}

export async function processSaveLeavePolicy(
  params: {
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    body: Partial<AnnualLeavePolicy>;
  },
  deps?: LeaveEngineDeps
): Promise<{ status: number; ok: boolean; error?: string; policy?: AnnualLeavePolicy }> {
  const { adminEmail, role, permissions, body } = params;
  if (role === 'viewer' || !hasLeavePermission(role, permissions, 'leave_policies')) {
    return { status: 403, ok: false, error: 'Forbidden: Only authorized HR administrators can configure leave policies.' };
  }

  const policyName = String(body.policyName || '').trim();
  if (!policyName) {
    return { status: 400, ok: false, error: 'Policy Name is required.' };
  }
  const annualDays = Number(body.annualEntitlementDays);
  if (!Number.isFinite(annualDays) || annualDays < 0 || annualDays > 365) {
    return { status: 400, ok: false, error: 'Annual Entitlement Days must be a valid number between 0 and 365.' };
  }
  const effectiveDate = String(body.effectiveDate || getTodayIsoDate()).trim();
  if (!parseIsoDateParts(effectiveDate)) {
    return { status: 400, ok: false, error: 'Valid Effective Date (YYYY-MM-DD) is required.' };
  }

  const getPolicies = deps?.getPolicies ?? (async () => getLeavePoliciesFromServer());
  const savePolicy = deps?.savePolicy ?? (async (p) => saveLeavePolicyToServer(p));
  const saveAudit = deps?.saveAuditLog ?? (async () => true);

  const existingList = await getPolicies();
  const policyId = String(body.policyId || '').trim() || makeLeaveId('pol');
  const existing = existingList.find((p) => p.policyId === policyId);
  const nowIso = new Date().toISOString();

  const policyRecord: AnnualLeavePolicy = {
    id: policyId,
    policyId,
    policyName,
    description: String(body.description || '').trim() || undefined,
    annualEntitlementDays: roundToTwoDecimals(annualDays),
    accrualMethod: body.accrualMethod || 'monthly_accrual',
    accrualFrequency: body.accrualFrequency || 'monthly',
    eligibilityStartRule: body.eligibilityStartRule || 'after_waiting_period',
    waitingPeriodDays: body.waitingPeriodDays !== undefined ? Math.max(0, Number(body.waitingPeriodDays) || 0) : 0,
    waitingPeriodMonths: body.waitingPeriodMonths !== undefined ? Math.max(0, Number(body.waitingPeriodMonths) || 0) : 0,
    tenureRules: Array.isArray(body.tenureRules) ? body.tenureRules : [],
    customSchedule: Array.isArray(body.customSchedule) ? body.customSchedule : undefined,
    leaveYearStartMonth: Math.min(12, Math.max(1, Number(body.leaveYearStartMonth) || 1)),
    leaveYearStartDay: Math.min(31, Math.max(1, Number(body.leaveYearStartDay) || 1)),
    prorationRule: body.prorationRule || 'calendar_days',
    roundingRule: body.roundingRule || 'nearest_half',
    maxAvailableBalance:
      body.maxAvailableBalance !== undefined && body.maxAvailableBalance !== null && String(body.maxAvailableBalance) !== ''
        ? Math.max(0, Number(body.maxAvailableBalance))
        : undefined,
    // Strictly enforced company policy: Unused annual leave NEVER carries forward
    allowCarryForward: false,
    effectiveDate,
    applicableGroups: Array.isArray(body.applicableGroups) ? body.applicableGroups.filter(Boolean) : [],
    status: body.status === 'inactive' ? 'inactive' : 'active',
    createdAt: existing?.createdAt || nowIso,
    createdBy: existing?.createdBy || adminEmail,
    updatedAt: nowIso,
    updatedBy: adminEmail,
  };

  const ok = await savePolicy(policyRecord);
  if (!ok) {
    return { status: 500, ok: false, error: 'Failed to save Annual Leave Policy.' };
  }

  await saveAudit(
    existing ? 'leave_policy_updated' : 'leave_policy_created',
    `${existing ? 'Updated' : 'Created'} annual leave policy "${policyRecord.policyName}" (${policyRecord.annualEntitlementDays} days/yr, ${policyRecord.accrualMethod}, no carry-forward)`,
    adminEmail
  );

  return { status: 200, ok: true, policy: policyRecord };
}

export async function processAssignEmployeePolicy(
  params: {
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    body: {
      employeeId: string;
      policyId: string;
      effectiveDate: string;
      employmentStartDate?: string;
      reason?: string;
      asOfDate?: string;
    };
  },
  deps?: LeaveEngineDeps
): Promise<{
  status: number;
  ok: boolean;
  error?: string;
  employee?: Employee;
  balance?: EmployeeLeaveBalance;
  changeLog?: LeavePolicyChangeLog;
}> {
  const { adminEmail, role, permissions, body } = params;
  if (role === 'viewer' || !hasLeavePermission(role, permissions, 'leave_policies')) {
    return { status: 403, ok: false, error: 'Forbidden: Permission leave_policies required.' };
  }
  const cleanEmpId = String(body.employeeId || '').trim().toUpperCase();
  const cleanPolicyId = String(body.policyId || '').trim();
  const effectiveDate = String(body.effectiveDate || getTodayIsoDate()).trim();
  if (!cleanEmpId || !cleanPolicyId) {
    return { status: 400, ok: false, error: 'employeeId and policyId are required.' };
  }
  if (!parseIsoDateParts(effectiveDate)) {
    return { status: 400, ok: false, error: 'Valid effectiveDate (YYYY-MM-DD) is required.' };
  }

  const getEmps = deps?.getEmployees ?? (async () => readServerEmployeesCache());
  const saveEmp = deps?.saveEmployee ?? (async (e) => saveEmployeeToFirestore(e));
  const getPolicies = deps?.getPolicies ?? (async () => getLeavePoliciesFromServer());
  const getBalances = deps?.getBalances ?? (async () => getLeaveBalancesFromServer());
  const saveBal = deps?.saveBalance ?? (async (b) => saveLeaveBalanceToServer(b));
  const getLogs = deps?.getPolicyChangeLogs ?? (async () => getLeavePolicyChangeLogsFromServer());
  const saveLog = deps?.savePolicyChangeLog ?? (async (l) => saveLeavePolicyChangeLogToServer(l));
  const saveAudit = deps?.saveAuditLog ?? (async () => true);

  const [emps, policies, balances, existingLogs] = await Promise.all([
    getEmps(),
    getPolicies(),
    getBalances(),
    getLogs(),
  ]);

  const emp = emps.find((e) => e.employeeId.toUpperCase() === cleanEmpId);
  if (!emp) return { status: 404, ok: false, error: `Employee '${cleanEmpId}' not found.` };
  const policy = policies.find((p) => p.policyId === cleanPolicyId);
  if (!policy) return { status: 404, ok: false, error: `Policy '${cleanPolicyId}' not found.` };

  const nextStartDate = body.employmentStartDate?.trim() || emp.employmentStartDate || '';
  if (!parseIsoDateParts(nextStartDate)) {
    return { status: 400, ok: false, error: 'Valid Employment Start Date (YYYY-MM-DD) is required before assigning a policy.' };
  }

  const nowIso = new Date().toISOString();
  const changeId = makeLeaveId('polchg');
  const changeLog: LeavePolicyChangeLog = {
    id: changeId,
    changeId,
    employeeId: emp.employeeId,
    employeeName: emp.employeeName,
    previousPolicyId: emp.annualLeavePolicyId,
    previousPolicyName: emp.annualLeavePolicyName,
    newPolicyId: policy.policyId,
    newPolicyName: policy.policyName,
    effectiveDate,
    reason: String(body.reason || '').trim() || 'Policy assignment updated by HR',
    changedBy: adminEmail,
    changedAt: nowIso,
  };

  const updatedEmp: Employee = {
    ...(emp.id ? { id: emp.id } : {}),
    employeeId: emp.employeeId,
    employeeName: emp.employeeName,
    ...(emp.idNumber ? { idNumber: emp.idNumber } : {}),
    position: emp.position,
    ...(emp.department ? { department: emp.department } : {}),
    telegramUsername: emp.telegramUsername || '',
    telegramChatId: emp.telegramChatId || '',
    abaAccount: emp.abaAccount || '',
    abaAccountName: emp.abaAccountName || '',
    status: emp.status,
    employmentStartDate: nextStartDate,
    ...(emp.employeeGroup ? { employeeGroup: emp.employeeGroup } : {}),
    annualLeavePolicyId: policy.policyId,
    annualLeavePolicyName: policy.policyName,
    leavePolicyEffectiveDate: effectiveDate,
    leaveBalanceInitialized: true,
    createdDate: emp.createdDate || nowIso,
    updatedDate: nowIso,
    updatedBy: adminEmail,
  };

  const asOfDate = body.asOfDate?.trim() || effectiveDate;
  const period = resolveLeaveYearPeriod(asOfDate, policy.leaveYearStartMonth, policy.leaveYearStartDay);
  const existingBal = balances.find(
    (b) => b.employeeId.toUpperCase() === emp.employeeId.toUpperCase() && b.leaveYear === period.leaveYear
  );

  const calc = calculateAnnualLeaveEntitlement({
    employee: updatedEmp,
    policy,
    asOfDate,
    existingBalance: existingBal,
    policyChangeLogs: [...existingLogs, changeLog],
    allPolicies: policies,
  });

  const balanceId = `${emp.employeeId}_${period.leaveYear}`;
  const updatedBalance: EmployeeLeaveBalance = existingBal?.isExpiredClosed
    ? existingBal
    : {
        id: balanceId,
        balanceId,
        employeeId: emp.employeeId,
        employeeName: emp.employeeName,
        policyId: policy.policyId,
        policyName: policy.policyName,
        leaveYear: period.leaveYear,
        leaveYearStart: period.leaveYearStart,
        leaveYearEnd: period.leaveYearEnd,
        openingBalance: 0,
        earnedLeave: calc.earnedLeave,
        usedLeave: calc.usedLeave,
        approvedAdjustments: calc.approvedAdjustments,
        expiredLeave: calc.expiredLeave,
        remainingBalance: calc.remainingBalance,
        isExpiredClosed: false,
        lastCalculatedAt: nowIso,
        updatedAt: nowIso,
      };

  await saveLog(changeLog);
  await saveEmp(updatedEmp);
  if (!existingBal?.isExpiredClosed) {
    await saveBal(updatedBalance);
  }
  await saveAudit(
    'employee_leave_policy_assigned',
    `Assigned leave policy "${policy.policyName}" to ${emp.employeeName} (${emp.employeeId}) effective ${effectiveDate}`,
    adminEmail
  );

  return { status: 200, ok: true, employee: updatedEmp, balance: updatedBalance, changeLog };
}

export async function processApplyLeaveMigration(
  params: {
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    body: {
      targetPolicyId?: string;
      asOfDate?: string;
      employeeIds?: string[];
    };
  },
  deps?: LeaveEngineDeps
): Promise<{
  status: number;
  ok: boolean;
  error?: string;
  initializedCount?: number;
  skippedCount?: number;
  preview?: ReturnType<typeof buildLeaveMigrationPreview>;
}> {
  const { adminEmail, role, body } = params;
  if (role !== 'superadmin') {
    return { status: 403, ok: false, error: 'Forbidden: Only Super Admin can run existing employee leave balance migration.' };
  }

  const getEmps = deps?.getEmployees ?? (async () => readServerEmployeesCache());
  const saveEmp = deps?.saveEmployee ?? (async (e) => saveEmployeeToFirestore(e));
  const getPolicies = deps?.getPolicies ?? (async () => getLeavePoliciesFromServer());
  const getBalances = deps?.getBalances ?? (async () => getLeaveBalancesFromServer());
  const saveBal = deps?.saveBalance ?? (async (b) => saveLeaveBalanceToServer(b));
  const saveTx = deps?.saveTransaction ?? (async (t) => saveLeaveTransactionToServer(t));
  const saveAudit = deps?.saveAuditLog ?? (async () => true);

  const asOfDate = body.asOfDate?.trim() || getTodayIsoDate();
  const [employees, policies, existingBalances] = await Promise.all([
    getEmps(),
    getPolicies(),
    getBalances(),
  ]);

  const preview = buildLeaveMigrationPreview({
    employees,
    policies,
    existingBalances,
    asOfDate,
    targetPolicyId: body.targetPolicyId,
  });

  const filterSet = Array.isArray(body.employeeIds) && body.employeeIds.length > 0
    ? new Set(body.employeeIds.map((id) => id.trim().toUpperCase()))
    : null;

  let initializedCount = 0;
  let skippedCount = 0;
  const nowIso = new Date().toISOString();

  for (const item of preview) {
    if (filterSet && !filterSet.has(item.employeeId.toUpperCase())) continue;
    if (item.status !== 'ready') {
      skippedCount++;
      continue;
    }

    const emp = employees.find((e) => e.employeeId.toUpperCase() === item.employeeId.toUpperCase());
    const policy = policies.find((p) => p.policyId === item.assignedPolicyId);
    if (!emp || !policy) {
      skippedCount++;
      continue;
    }

    const period = resolveLeaveYearPeriod(asOfDate, policy.leaveYearStartMonth, policy.leaveYearStartDay);
    const balanceId = `${emp.employeeId}_${period.leaveYear}`;
    const bal: EmployeeLeaveBalance = {
      id: balanceId,
      balanceId,
      employeeId: emp.employeeId,
      employeeName: emp.employeeName,
      policyId: policy.policyId,
      policyName: policy.policyName,
      leaveYear: period.leaveYear,
      leaveYearStart: period.leaveYearStart,
      leaveYearEnd: period.leaveYearEnd,
      openingBalance: 0,
      earnedLeave: item.earnedLeave,
      usedLeave: 0,
      approvedAdjustments: 0,
      expiredLeave: 0,
      remainingBalance: item.remainingBalance,
      isExpiredClosed: false,
      lastCalculatedAt: nowIso,
      updatedAt: nowIso,
    };

    const txId = `tx_mig_${emp.employeeId}_${period.leaveYear}`;
    const tx: LeaveBalanceTransaction = {
      id: txId,
      transactionId: txId,
      employeeId: emp.employeeId,
      employeeName: emp.employeeName,
      leaveYear: period.leaveYear,
      transactionType: 'annual_accrual',
      daysDelta: item.earnedLeave,
      balanceBefore: 0,
      balanceAfter: item.remainingBalance,
      reason: `Migration initialization under "${policy.policyName}" as of ${asOfDate} (Opening Balance: 0)`,
      createdBy: adminEmail,
      createdAt: nowIso,
      idempotencyKey: txId,
    };

    await saveEmp({
      ...emp,
      annualLeavePolicyId: policy.policyId,
      annualLeavePolicyName: policy.policyName,
      leavePolicyEffectiveDate: emp.leavePolicyEffectiveDate || period.leaveYearStart,
      leaveBalanceInitialized: true,
      updatedDate: nowIso,
    });
    await saveBal(bal);
    await saveTx(tx);
    initializedCount++;
  }

  await saveAudit(
    'leave_migration_applied',
    `Initialized leave balances for ${initializedCount} employees (${skippedCount} skipped) as of ${asOfDate}`,
    adminEmail
  );

  return { status: 200, ok: true, initializedCount, skippedCount, preview };
}

export async function processManualLeaveAdjustment(
  params: {
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    body: {
      employeeId: string;
      leaveYear: string;
      days: number;
      reason: string;
    };
  },
  deps?: LeaveEngineDeps
): Promise<{ status: number; ok: boolean; error?: string; balance?: EmployeeLeaveBalance; transaction?: LeaveBalanceTransaction }> {
  const { adminEmail, role, permissions, body } = params;
  if (role === 'viewer' || !hasLeavePermission(role, permissions, 'leave_adjust')) {
    return { status: 403, ok: false, error: 'Forbidden: Permission leave_adjust required.' };
  }
  const empId = String(body.employeeId || '').trim().toUpperCase();
  const leaveYear = String(body.leaveYear || '').trim();
  const days = roundToTwoDecimals(Number(body.days));
  const reason = String(body.reason || '').trim();

  if (!empId || !leaveYear) return { status: 400, ok: false, error: 'employeeId and leaveYear are required.' };
  if (!Number.isFinite(days) || days === 0) return { status: 400, ok: false, error: 'Adjustment days must be a non-zero number.' };
  if (!reason) return { status: 400, ok: false, error: 'A detailed reason is required for manual balance adjustments.' };

  const withLock = deps?.withLock ?? withLeaveLock;
  return withLock(`adjust_${empId}_${leaveYear}`, async () => {
    const getBalances = deps?.getBalances ?? (async () => getLeaveBalancesFromServer());
    const saveBal = deps?.saveBalance ?? (async (b) => saveLeaveBalanceToServer(b));
    const saveTx = deps?.saveTransaction ?? (async (t) => saveLeaveTransactionToServer(t));
    const saveAudit = deps?.saveAuditLog ?? (async () => true);

    const balances = await getBalances();
    const bal = balances.find((b) => b.employeeId.toUpperCase() === empId && b.leaveYear === leaveYear);
    if (!bal) {
      return { status: 404, ok: false, error: `No leave balance record found for ${empId} in leave year ${leaveYear}. Initialize balance first.` };
    }
    if (bal.isExpiredClosed) {
      return { status: 409, ok: false, error: `Leave year ${leaveYear} is closed and expired. Closed balances cannot be altered.` };
    }

    const before = roundToTwoDecimals(bal.remainingBalance);
    const nextAdjustments = roundToTwoDecimals(bal.approvedAdjustments + days);
    const after = roundToTwoDecimals(bal.openingBalance + bal.earnedLeave + nextAdjustments - bal.usedLeave - bal.expiredLeave);
    if (after < 0) {
      return { status: 400, ok: false, error: `Adjustment would result in a negative remaining balance (${after} days).` };
    }

    const nowIso = new Date().toISOString();
    const nextBal: EmployeeLeaveBalance = {
      ...bal,
      approvedAdjustments: nextAdjustments,
      remainingBalance: after,
      updatedAt: nowIso,
    };

    const txId = makeLeaveId('tx_adj');
    const tx: LeaveBalanceTransaction = {
      id: txId,
      transactionId: txId,
      employeeId: bal.employeeId,
      employeeName: bal.employeeName,
      leaveYear: bal.leaveYear,
      transactionType: 'manual_adjustment',
      daysDelta: days,
      balanceBefore: before,
      balanceAfter: after,
      reason,
      createdBy: adminEmail,
      createdAt: nowIso,
    };

    await saveBal(nextBal);
    await saveTx(tx);
    await saveAudit(
      'leave_balance_adjusted',
      `Adjusted annual leave balance for ${bal.employeeName} (${bal.employeeId}, ${leaveYear}) by ${days > 0 ? `+${days}` : days} days (${before} -> ${after}). Reason: ${reason}`,
      adminEmail
    );

    return { status: 200, ok: true, balance: nextBal, transaction: tx };
  });
}

export async function processSubmitLeaveRequest(
  params: {
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    body: {
      employeeId: string;
      leaveType: LeaveType;
      startDate: string;
      endDate: string;
      totalDays?: number;
      reason?: string;
    };
  },
  deps?: LeaveEngineDeps
): Promise<{ status: number; ok: boolean; error?: string; request?: LeaveRequest; evaluation?: ReturnType<typeof evaluateLeaveRequestBalance> }> {
  const { adminEmail, role, permissions, body } = params;
  if (
    role === 'viewer' ||
    (!hasLeavePermission(role, permissions, 'leave_requests') && !hasLeavePermission(role, permissions, 'leave_approve'))
  ) {
    return { status: 403, ok: false, error: 'Forbidden: Permission leave_requests required to create leave requests.' };
  }

  const empId = String(body.employeeId || '').trim().toUpperCase();
  const leaveType = body.leaveType;
  const startDate = String(body.startDate || '').trim();
  const endDate = String(body.endDate || '').trim();

  if (!empId || !leaveType || !parseIsoDateParts(startDate) || !parseIsoDateParts(endDate)) {
    return { status: 400, ok: false, error: 'Valid employeeId, leaveType, startDate, and endDate (YYYY-MM-DD) are required.' };
  }
  if (endDate < startDate) {
    return { status: 400, ok: false, error: 'End Date cannot be earlier than Start Date.' };
  }

  const computedDays = body.totalDays !== undefined && Number(body.totalDays) > 0
    ? roundToTwoDecimals(Number(body.totalDays))
    : daysBetweenInclusive(startDate, endDate);

  const getEmps = deps?.getEmployees ?? (async () => readServerEmployeesCache());
  const getPolicies = deps?.getPolicies ?? (async () => getLeavePoliciesFromServer());
  const getBalances = deps?.getBalances ?? (async () => getLeaveBalancesFromServer());
  const saveReq = deps?.saveRequest ?? (async (r) => saveLeaveRequestToServer(r));
  const saveAudit = deps?.saveAuditLog ?? (async () => true);

  const [emps, policies, balances] = await Promise.all([getEmps(), getPolicies(), getBalances()]);
  const emp = emps.find((e) => e.employeeId.toUpperCase() === empId);
  if (!emp) {
    return { status: 404, ok: false, error: `Employee '${empId}' not found.` };
  }

  const policy = emp.annualLeavePolicyId
    ? policies.find((p) => p.policyId === emp.annualLeavePolicyId)
    : undefined;
  const period = resolveLeaveYearPeriod(
    startDate,
    policy?.leaveYearStartMonth || 1,
    policy?.leaveYearStartDay || 1
  );
  const bal = balances.find((b) => b.employeeId.toUpperCase() === empId && b.leaveYear === period.leaveYear);
  const available = bal ? bal.remainingBalance : 0;

  const evaluation = evaluateLeaveRequestBalance({
    leaveType,
    totalDays: computedDays,
    availableBalance: available,
    isConfiguredPolicy: leaveType !== 'annual' || Boolean(emp.employmentStartDate && policy && bal),
  });

  const nowIso = new Date().toISOString();
  const requestId = makeLeaveId('lreq');
  const reqRecord: LeaveRequest = {
    id: requestId,
    requestId,
    employeeId: emp.employeeId,
    employeeName: emp.employeeName,
    leaveType,
    startDate,
    endDate,
    totalDays: computedDays,
    isPaidLeave: leaveType !== 'unpaid',
    leaveYear: period.leaveYear,
    affectedPayrollMonths: getAffectedPayrollMonths(startDate, endDate),
    reason: String(body.reason || '').trim() || undefined,
    status: 'pending',
    balanceShortageDays: evaluation.shortageDays > 0 ? evaluation.shortageDays : undefined,
    createdBy: adminEmail,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await saveReq(reqRecord);
  await saveAudit(
    'leave_request_created',
    `Submitted ${leaveType} leave request (${computedDays}d: ${startDate} to ${endDate}) for ${emp.employeeName} (${emp.employeeId}) — Status: pending`,
    adminEmail
  );

  return { status: 200, ok: true, request: reqRecord, evaluation };
}

export async function processReviewLeaveRequest(
  params: {
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    body: {
      requestId: string;
      action: 'approve' | 'reject' | 'cancel';
      reviewNotes?: string;
      splitPaidAnnualDays?: number;
      splitUnpaidDays?: number;
    };
  },
  deps?: LeaveEngineDeps
): Promise<{
  status: number;
  ok: boolean;
  error?: string;
  request?: LeaveRequest;
  balance?: EmployeeLeaveBalance;
  evaluation?: ReturnType<typeof evaluateLeaveRequestBalance>;
  updatedPayrolls?: PayrollRecord[];
  skippedLockedMonths?: string[];
}> {
  const { adminEmail, role, permissions, body } = params;
  const action = body.action;
  if (role === 'viewer') {
    return { status: 403, ok: false, error: 'Forbidden: Viewer role cannot approve, reject, or cancel leave requests.' };
  }
  if (action === 'approve' || action === 'reject') {
    if (!hasLeavePermission(role, permissions, 'leave_approve')) {
      return { status: 403, ok: false, error: 'Forbidden: Permission leave_approve is required.' };
    }
  } else if (action === 'cancel') {
    if (!hasLeavePermission(role, permissions, 'leave_approve') && !hasLeavePermission(role, permissions, 'leave_requests')) {
      return { status: 403, ok: false, error: 'Forbidden: Permission leave_approve or leave_requests required to cancel.' };
    }
  } else {
    return { status: 400, ok: false, error: 'Invalid review action. Expected approve, reject, or cancel.' };
  }

  const requestId = String(body.requestId || '').trim();
  if (!requestId) return { status: 400, ok: false, error: 'requestId is required.' };

  const withLock = deps?.withLock ?? withLeaveLock;
  return withLock(`req_${requestId}`, async () => {
    const getReqs = deps?.getRequests ?? (async () => getLeaveRequestsFromServer());
    const saveReq = deps?.saveRequest ?? (async (r) => saveLeaveRequestToServer(r));
    const getEmps = deps?.getEmployees ?? (async () => readServerEmployeesCache());
    const getPolicies = deps?.getPolicies ?? (async () => getLeavePoliciesFromServer());
    const getBalances = deps?.getBalances ?? (async () => getLeaveBalancesFromServer());
    const saveBal = deps?.saveBalance ?? (async (b) => saveLeaveBalanceToServer(b));
    const getTxs = deps?.getTransactions ?? (async () => getLeaveTransactionsFromServer());
    const saveTx = deps?.saveTransaction ?? (async (t) => saveLeaveTransactionToServer(t));
    const saveAudit = deps?.saveAuditLog ?? (async () => true);

    const [requests, emps, policies, balances, existingTxs] = await Promise.all([
      getReqs(),
      getEmps(),
      getPolicies(),
      getBalances(),
      getTxs(),
    ]);

    const reqItem = requests.find((r) => r.requestId === requestId || r.id === requestId);
    if (!reqItem) return { status: 404, ok: false, error: `Leave request '${requestId}' not found.` };

    const nowIso = new Date().toISOString();

    if (action === 'reject') {
      if (reqItem.status !== 'pending') {
        return { status: 409, ok: false, error: `Cannot reject request in '${reqItem.status}' status.` };
      }
      const rejected: LeaveRequest = {
        ...reqItem,
        status: 'rejected',
        reviewedBy: adminEmail,
        reviewedAt: nowIso,
        reviewNotes: String(body.reviewNotes || '').trim() || undefined,
        updatedAt: nowIso,
      };
      await saveReq(rejected);
      await saveAudit(
        'leave_request_rejected',
        `Rejected ${reqItem.leaveType} leave request ${requestId} for ${reqItem.employeeName} (${reqItem.employeeId})`,
        adminEmail
      );
      return { status: 200, ok: true, request: rejected };
    }

    if (action === 'cancel') {
      if (reqItem.status === 'cancelled') {
        return { status: 409, ok: false, error: 'Leave request is already cancelled.' };
      }
      if (reqItem.status === 'rejected') {
        return { status: 409, ok: false, error: 'Rejected leave requests cannot be cancelled.' };
      }

      const wasApproved = reqItem.status === 'approved';
      const paidAnnualUsed = roundToTwoDecimals(reqItem.approvedPaidAnnualDays ?? (reqItem.leaveType === 'annual' && reqItem.isPaidLeave ? reqItem.totalDays : 0));
      let nextBal: EmployeeLeaveBalance | undefined;

      if (wasApproved && reqItem.leaveType === 'annual' && paidAnnualUsed > 0) {
        const bal = balances.find(
          (b) => b.employeeId.toUpperCase() === reqItem.employeeId.toUpperCase() && b.leaveYear === reqItem.leaveYear
        );
        if (bal && !bal.isExpiredClosed) {
          const before = bal.remainingBalance;
          const nextUsed = Math.max(0, roundToTwoDecimals(bal.usedLeave - paidAnnualUsed));
          const after = roundToTwoDecimals(bal.openingBalance + bal.earnedLeave + bal.approvedAdjustments - nextUsed - bal.expiredLeave);
          nextBal = { ...bal, usedLeave: nextUsed, remainingBalance: after, updatedAt: nowIso };
          const revTxId = `tx_rev_${requestId}`;
          if (!existingTxs.some((t) => t.idempotencyKey === revTxId || t.transactionId === revTxId)) {
            await saveTx({
              id: revTxId,
              transactionId: revTxId,
              employeeId: reqItem.employeeId,
              employeeName: reqItem.employeeName,
              leaveYear: reqItem.leaveYear,
              transactionType: 'reversal',
              daysDelta: paidAnnualUsed,
              balanceBefore: before,
              balanceAfter: after,
              relatedRequestId: requestId,
              reason: `Reversed approved leave ${requestId} on cancellation (${body.reviewNotes || 'Cancelled by HR'})`,
              createdBy: adminEmail,
              createdAt: nowIso,
              idempotencyKey: revTxId,
            });
          }
          await saveBal(nextBal);
        }
      }

      const cancelled: LeaveRequest = {
        ...reqItem,
        status: 'cancelled',
        reviewedBy: adminEmail,
        reviewedAt: nowIso,
        reviewNotes: String(body.reviewNotes || '').trim() || reqItem.reviewNotes,
        updatedAt: nowIso,
      };
      await saveReq(cancelled);

      let updatedPayrolls: PayrollRecord[] = [];
      let skippedLockedMonths: string[] = [];
      if (wasApproved) {
        const nextReqList = requests.map((r) => (r.requestId === requestId ? cancelled : r));
        const syncRes = await applyApprovedLeaveToAffectedPayrolls(
          reqItem.employeeId,
          reqItem.affectedPayrollMonths || getAffectedPayrollMonths(reqItem.startDate, reqItem.endDate),
          nextReqList,
          deps || {},
          adminEmail
        );
        updatedPayrolls = syncRes.updatedRecords;
        skippedLockedMonths = syncRes.skippedLockedMonths;
      }

      await saveAudit(
        'leave_request_cancelled',
        `Cancelled ${wasApproved ? 'previously approved ' : ''}leave request ${requestId} for ${reqItem.employeeName} (${reqItem.employeeId})`,
        adminEmail
      );
      return { status: 200, ok: true, request: cancelled, balance: nextBal, updatedPayrolls, skippedLockedMonths };
    }

    // ACTION === 'approve'
    if (reqItem.status === 'approved') {
      return { status: 409, ok: false, error: 'Duplicate Approval Blocked: This leave request has already been approved.' };
    }
    if (reqItem.status !== 'pending') {
      return { status: 409, ok: false, error: `Cannot approve request in '${reqItem.status}' status.` };
    }

    const emp = emps.find((e) => e.employeeId.toUpperCase() === reqItem.employeeId.toUpperCase());
    const policy = emp?.annualLeavePolicyId
      ? policies.find((p) => p.policyId === emp.annualLeavePolicyId)
      : undefined;
    const bal = balances.find(
      (b) => b.employeeId.toUpperCase() === reqItem.employeeId.toUpperCase() && b.leaveYear === reqItem.leaveYear
    );

    if (reqItem.leaveType === 'annual') {
      if (!emp?.employmentStartDate || !policy || !bal) {
        return {
          status: 400,
          ok: false,
          error: 'Employee must have an Employment Start Date, an active Annual Leave Policy, and an initialized balance before approving Annual Leave.',
        };
      }
      if (bal.isExpiredClosed) {
        return {
          status: 409,
          ok: false,
          error: `Leave year ${bal.leaveYear} is already closed and expired.`,
        };
      }
    }

    const evaluation = evaluateLeaveRequestBalance({
      leaveType: reqItem.leaveType,
      totalDays: reqItem.totalDays,
      availableBalance: bal ? bal.remainingBalance : 0,
      splitPaidAnnualDays: body.splitPaidAnnualDays,
      splitUnpaidDays: body.splitUnpaidDays,
      isConfiguredPolicy: reqItem.leaveType !== 'annual' || Boolean(emp?.employmentStartDate && policy && bal),
    });

    if (!evaluation.canApprove) {
      return {
        status: 409,
        ok: false,
        error: evaluation.error || 'Cannot approve leave request due to insufficient balance.',
        evaluation,
      };
    }

    const approvedPaidAnnualDays = evaluation.suggestedPaidAnnualDays;
    const approvedUnpaidDays = evaluation.suggestedUnpaidDays;
    let nextBal: EmployeeLeaveBalance | undefined;

    if (reqItem.leaveType === 'annual' && bal && approvedPaidAnnualDays > 0) {
      const txId = `tx_app_${requestId}`;
      if (existingTxs.some((t) => t.idempotencyKey === txId || t.transactionId === txId)) {
        return { status: 409, ok: false, error: 'Duplicate deduction prevented: balance transaction already exists for this request.' };
      }

      const before = roundToTwoDecimals(bal.remainingBalance);
      const nextUsed = roundToTwoDecimals(bal.usedLeave + approvedPaidAnnualDays);
      const after = roundToTwoDecimals(
        bal.openingBalance + bal.earnedLeave + bal.approvedAdjustments - nextUsed - bal.expiredLeave
      );

      nextBal = {
        ...bal,
        usedLeave: nextUsed,
        remainingBalance: after,
        updatedAt: nowIso,
      };

      const tx: LeaveBalanceTransaction = {
        id: txId,
        transactionId: txId,
        employeeId: reqItem.employeeId,
        employeeName: reqItem.employeeName,
        leaveYear: reqItem.leaveYear,
        transactionType: 'approved_leave',
        daysDelta: -approvedPaidAnnualDays,
        balanceBefore: before,
        balanceAfter: after,
        relatedRequestId: requestId,
        reason:
          approvedUnpaidDays > 0
            ? `Approved Annual Leave (Split: ${approvedPaidAnnualDays}d Paid Annual + ${approvedUnpaidDays}d Unpaid)`
            : `Approved Paid Annual Leave (${approvedPaidAnnualDays}d: ${reqItem.startDate} to ${reqItem.endDate})`,
        createdBy: adminEmail,
        createdAt: nowIso,
        idempotencyKey: txId,
      };

      await saveBal(nextBal);
      await saveTx(tx);
    }

    const approvedReq: LeaveRequest = {
      ...reqItem,
      status: 'approved',
      isPaidLeave: reqItem.leaveType !== 'unpaid' && (reqItem.leaveType !== 'annual' || approvedPaidAnnualDays > 0),
      approvedPaidAnnualDays,
      approvedUnpaidDays,
      balanceShortageDays: evaluation.shortageDays > 0 ? evaluation.shortageDays : undefined,
      reviewedBy: adminEmail,
      reviewedAt: nowIso,
      reviewNotes: String(body.reviewNotes || '').trim() || undefined,
      updatedAt: nowIso,
    };

    await saveReq(approvedReq);

    const nextReqList = requests.map((r) => (r.requestId === requestId ? approvedReq : r));
    const affectedMonths =
      approvedReq.affectedPayrollMonths && approvedReq.affectedPayrollMonths.length > 0
        ? approvedReq.affectedPayrollMonths
        : getAffectedPayrollMonths(approvedReq.startDate, approvedReq.endDate);

    const syncRes = await applyApprovedLeaveToAffectedPayrolls(
      approvedReq.employeeId,
      affectedMonths,
      nextReqList,
      deps || {},
      adminEmail
    );

    await saveAudit(
      'leave_request_approved',
      `Approved ${approvedReq.leaveType} leave ${requestId} for ${approvedReq.employeeName} (${approvedReq.employeeId}): Paid Annual=${approvedPaidAnnualDays}d, Unpaid=${approvedUnpaidDays}d`,
      adminEmail
    );

    return {
      status: 200,
      ok: true,
      request: approvedReq,
      balance: nextBal,
      evaluation,
      updatedPayrolls: syncRes.updatedRecords,
      skippedLockedMonths: syncRes.skippedLockedMonths,
    };
  });
}

export async function processConfirmYearEndExpiration(
  params: {
    adminEmail: string;
    role: AdminRoleValue | null;
    permissions: string[];
    body: {
      previousLeaveYear: string;
      employeeIds?: string[];
    };
  },
  deps?: LeaveEngineDeps
): Promise<{
  status: number;
  ok: boolean;
  error?: string;
  expiredCount?: number;
  totalExpiredDays?: number;
  runs?: LeaveExpirationRun[];
  newYearBalances?: EmployeeLeaveBalance[];
}> {
  const { adminEmail, role, permissions, body } = params;
  if (role === 'viewer' || !hasLeavePermission(role, permissions, 'leave_expire')) {
    return { status: 403, ok: false, error: 'Forbidden: Only Super Admin or authorized leave_expire role can confirm year-end expiration.' };
  }

  const prevYear = String(body.previousLeaveYear || '').trim();
  if (!prevYear) {
    return { status: 400, ok: false, error: 'previousLeaveYear is required.' };
  }

  const withLock = deps?.withLock ?? withLeaveLock;
  return withLock(`expire_${prevYear}`, async () => {
    const getEmps = deps?.getEmployees ?? (async () => readServerEmployeesCache());
    const getPolicies = deps?.getPolicies ?? (async () => getLeavePoliciesFromServer());
    const getBalances = deps?.getBalances ?? (async () => getLeaveBalancesFromServer());
    const saveBal = deps?.saveBalance ?? (async (b) => saveLeaveBalanceToServer(b));
    const saveTx = deps?.saveTransaction ?? (async (t) => saveLeaveTransactionToServer(t));
    const getRuns = deps?.getExpirationRuns ?? (async () => getLeaveExpirationRunsFromServer());
    const saveRun = deps?.saveExpirationRun ?? (async (r) => saveLeaveExpirationRunToServer(r));
    const saveAudit = deps?.saveAuditLog ?? (async () => true);

    const [emps, policies, balances, existingRuns] = await Promise.all([
      getEmps(),
      getPolicies(),
      getBalances(),
      getRuns(),
    ]);

    const preview = buildLeaveExpirationPreview({
      employees: emps,
      policies,
      balances,
      expirationRuns: existingRuns,
      previousLeaveYear: prevYear,
    });

    if (preview.length === 0) {
      return { status: 404, ok: false, error: `No leave balance records found for leave year ${prevYear}.` };
    }

    const filterSet =
      Array.isArray(body.employeeIds) && body.employeeIds.length > 0
        ? new Set(body.employeeIds.map((id) => id.trim().toUpperCase()))
        : null;

    const candidates = preview.filter((item) => !filterSet || filterSet.has(item.employeeId.toUpperCase()));
    const eligible = candidates.filter((item) => !item.alreadyExpired);
    if (eligible.length === 0) {
      return {
        status: 409,
        ok: false,
        error: `Duplicate Expiration Blocked: Year-end expiration for ${prevYear} has already been processed and closed.`,
      };
    }

    const policyMap = new Map(policies.map((p) => [p.policyId, p]));
    const nowIso = new Date().toISOString();
    const createdRuns: LeaveExpirationRun[] = [];
    const createdNewYearBalances: EmployeeLeaveBalance[] = [];
    let totalExpiredDays = 0;

    for (const item of eligible) {
      const prevBal = balances.find(
        (b) => b.employeeId.toUpperCase() === item.employeeId.toUpperCase() && b.leaveYear === prevYear
      );
      if (!prevBal || prevBal.isExpiredClosed) continue;

      const daysToExpire = Math.max(0, roundToTwoDecimals(prevBal.remainingBalance));
      const closedPrevBal: EmployeeLeaveBalance = {
        ...prevBal,
        expiredLeave: roundToTwoDecimals(prevBal.expiredLeave + daysToExpire),
        remainingBalance: 0,
        isExpiredClosed: true,
        closedAt: nowIso,
        updatedAt: nowIso,
      };
      await saveBal(closedPrevBal);

      const expTxId = `tx_exp_${prevBal.employeeId}_${prevYear}`;
      await saveTx({
        id: expTxId,
        transactionId: expTxId,
        employeeId: prevBal.employeeId,
        employeeName: prevBal.employeeName,
        leaveYear: prevYear,
        transactionType: 'leave_expiration',
        daysDelta: -daysToExpire,
        balanceBefore: daysToExpire,
        balanceAfter: 0,
        reason: `Year-end unused annual leave expiration (${prevYear} -> ${item.newLeaveYear}, No Carry-Forward policy)`,
        createdBy: adminEmail,
        createdAt: nowIso,
        idempotencyKey: expTxId,
      });

      const policy = policyMap.get(prevBal.policyId);
      const nextPeriod = getNextLeaveYearPeriod(
        prevYear,
        policy?.leaveYearStartMonth || 1,
        policy?.leaveYearStartDay || 1
      );
      const nextBalId = `${prevBal.employeeId}_${nextPeriod.leaveYear}`;
      const existingNext = balances.find((b) => b.balanceId === nextBalId);
      const nextBal: EmployeeLeaveBalance = existingNext
        ? { ...existingNext, openingBalance: 0, updatedAt: nowIso }
        : {
            id: nextBalId,
            balanceId: nextBalId,
            employeeId: prevBal.employeeId,
            employeeName: prevBal.employeeName,
            policyId: prevBal.policyId,
            policyName: prevBal.policyName,
            leaveYear: nextPeriod.leaveYear,
            leaveYearStart: nextPeriod.leaveYearStart,
            leaveYearEnd: nextPeriod.leaveYearEnd,
            openingBalance: 0, // Strict zero carry-forward
            earnedLeave: 0,
            usedLeave: 0,
            approvedAdjustments: 0,
            expiredLeave: 0,
            remainingBalance: 0,
            isExpiredClosed: false,
            lastCalculatedAt: nowIso,
            updatedAt: nowIso,
          };
      await saveBal(nextBal);
      createdNewYearBalances.push(nextBal);

      const runId = `exp_${prevYear}_${prevBal.employeeId}`;
      const runRec: LeaveExpirationRun = {
        id: runId,
        runId,
        employeeId: prevBal.employeeId,
        employeeName: prevBal.employeeName,
        previousLeaveYear: prevYear,
        newLeaveYear: nextPeriod.leaveYear,
        expiredDays: daysToExpire,
        newOpeningBalance: 0,
        executedBy: adminEmail,
        executedAt: nowIso,
        status: 'completed',
      };
      await saveRun(runRec);
      createdRuns.push(runRec);
      totalExpiredDays = roundToTwoDecimals(totalExpiredDays + daysToExpire);
    }

    await saveAudit(
      'leave_year_expired',
      `Confirmed year-end annual leave expiration for ${prevYear}: ${createdRuns.length} employees closed, ${totalExpiredDays} unused days expired (No Carry-Forward, New Opening Balance = 0)`,
      adminEmail
    );

    return {
      status: 200,
      ok: true,
      expiredCount: createdRuns.length,
      totalExpiredDays,
      runs: createdRuns,
      newYearBalances: createdNewYearBalances,
    };
  });
}

function getDefaultServerLeaveDeps(idToken?: string): LeaveEngineDeps {
  return {
    getEmployees: async () => {
      const remote = await getEmployeesFromFirestore(idToken);
      return remote.length > 0 ? remote : readServerEmployeesCache();
    },
    saveEmployee: async (emp) => saveEmployeeToFirestore(emp, idToken),
    getPolicies: async () => getLeavePoliciesFromServer(idToken),
    savePolicy: async (p) => saveLeavePolicyToServer(p, idToken),
    getBalances: async () => getLeaveBalancesFromServer(idToken),
    saveBalance: async (b) => saveLeaveBalanceToServer(b, idToken),
    getPolicyChangeLogs: async () => getLeavePolicyChangeLogsFromServer(idToken),
    savePolicyChangeLog: async (l) => saveLeavePolicyChangeLogToServer(l, idToken),
    getRequests: async () => getLeaveRequestsFromServer(idToken),
    saveRequest: async (r) => saveLeaveRequestToServer(r, idToken),
    getTransactions: async () => getLeaveTransactionsFromServer(idToken),
    saveTransaction: async (t) => saveLeaveTransactionToServer(t, idToken),
    getExpirationRuns: async () => getLeaveExpirationRunsFromServer(idToken),
    saveExpirationRun: async (r) => saveLeaveExpirationRunToServer(r, idToken),
    getMonthPayrollRecords: async (monthId) => {
      const remote = idToken ? await getPayrollRecordsByMonthFromFirestore(monthId, idToken) : [];
      if (remote.length > 0) return remote;
      return Object.values(readServerRecordsCache()).filter((r) => r.payrollMonth === monthId);
    },
    savePayrollRecord: async (rec) => {
      writeServerRecordsCache([rec]);
      return idToken ? savePayrollRecordToFirestore(rec, idToken) : true;
    },
    syncMonthTotals: async (monthId, count, totalAmount) =>
      idToken ? syncPayrollMonthTotalsInFirestore(monthId, count, totalAmount, idToken) : true,
    saveAuditLog: async (action, details, actor) =>
      saveAuditLogToFirestore(action, details, actor, idToken),
    withLock: withLeaveLock,
  };
}

app.all('/api/leave/*', async (req: Request, res: Response) => {
  try {
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.isAuthorized) {
      res.status(401).json({ error: 'Unauthorized: Valid HR Admin authentication required.' });
      return;
    }
    res.status(410).json({
      ok: false,
      error: 'Annual Leave Management is temporarily disabled.',
    });
  } catch (err: any) {
    res.status(500).json({ error: sanitizeTelegramLog(err) || 'Annual Leave Management is temporarily disabled.' });
  }
});

// ---------------------- VITE & STATIC FILES ----------------------

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 HR Salary CMS Server running on http://localhost:${PORT}`);
    // Ensure /start command is listed in Telegram's official Menu button and verify webhook reachability
    resolveBotToken()
      .then(async (token) => {
        if (!token) return null;
        await ensureBotStartCommandRegistered(token).catch((err) => {
          console.warn('[Telegram] Startup /start command registration warning:', sanitizeTelegramLog(err));
        });
        if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
          return syncTelegramWebhook(token);
        }
        return null;
      })
      .catch((err) => {
        console.warn('[Telegram] Startup webhook sync warning:', sanitizeTelegramLog(err));
      });
  });
}

/**
 * Background poller:
 * CRITICAL REQUIREMENT:
 * - Only one active Telegram update receiving mode at a time.
 * - Do not run getUpdates polling when a reachable webhook is active.
 * - Only advance lastUpdateId after update is processed or confirmed processed.
 */
export interface PollerTickDeps {
  getLastWebhookReceivedTime?: () => number;
  resolveToken?: () => Promise<string>;
  checkWebhookStatus?: (token: string) => Promise<{ active: boolean; networkError: boolean }>;
  fetchUpdates?: (token: string, offset: number) => Promise<{ ok: boolean; status?: number; result?: any[]; description?: string }>;
  handleUpdate?: (update: any, token: string) => Promise<boolean>;
  isClaimedInMemory?: (updateKey: string) => boolean;
  isProcessedInFirestore?: (updateId: number) => Promise<boolean>;
  getLastUpdateId?: () => number;
  setLastUpdateId?: (id: number) => void;
}

export async function runTelegramPollerTick(
  deps?: PollerTickDeps
): Promise<{ status: 'skipped' | 'ok' | 'transient_error' | 'api_error'; error?: string }> {
  const now = Date.now();
  const lastWebhookTs = deps?.getLastWebhookReceivedTime ? deps.getLastWebhookReceivedTime() : lastWebhookReceivedTime;
  if (now - lastWebhookTs < 120000) {
    return { status: 'skipped' };
  }

  const token = await (deps?.resolveToken ? deps.resolveToken() : resolveBotToken());
  if (!token) {
    return { status: 'skipped' };
  }

  const webhookStatus = await (deps?.checkWebhookStatus
    ? deps.checkWebhookStatus(token)
    : checkTelegramWebhookStatus(token));
  if (webhookStatus.active) {
    return { status: 'skipped' };
  }
  if (webhookStatus.networkError) {
    return { status: 'transient_error', error: 'Telegram API unreachable during webhook check' };
  }

  const currentLastId = deps?.getLastUpdateId ? deps.getLastUpdateId() : lastUpdateId;
  const setLastId = deps?.setLastUpdateId ?? ((id: number) => { lastUpdateId = id; });

  try {
    let data: { ok: boolean; status?: number; result?: any[]; description?: string };
    if (deps?.fetchUpdates) {
      data = await deps.fetchUpdates(token, currentLastId + 1);
      if (!data.ok && data.status === 409) {
        const desc = String(data.description || '');
        if (/webhook/i.test(desc)) {
          cachedWebhookActive = true;
          lastCheckedWebhookTime = Date.now();
          return { status: 'skipped' };
        }
        cachedWebhookActive = null;
        return { status: 'transient_error', error: desc || 'HTTP 409' };
      }
    } else {
      const url = `https://api.telegram.org/bot${token}/getUpdates?offset=${currentLastId + 1}&limit=10&timeout=0`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) {
        if (res.status === 409) {
          const errData = await res.json().catch(() => null);
          const desc = String(errData?.description || '');
          if (/webhook/i.test(desc)) {
            cachedWebhookActive = true;
            lastCheckedWebhookTime = Date.now();
            return { status: 'skipped' };
          }
          cachedWebhookActive = null;
          return { status: 'transient_error', error: desc || 'HTTP 409' };
        }
        if (res.status >= 500 || res.status === 429) {
          return { status: 'transient_error', error: `HTTP ${res.status}` };
        }
        return { status: 'api_error', error: `HTTP ${res.status}` };
      }
      data = await res.json();
    }

    if (data.ok && Array.isArray(data.result)) {
      let highestId = currentLastId;
      for (const update of data.result) {
        const updateKey = String(update.update_id ?? '').trim();
        const ok = await (deps?.handleUpdate
          ? deps.handleUpdate(update, token)
          : processTelegramUpdate(update, token));
        const inMem = deps?.isClaimedInMemory
          ? deps.isClaimedInMemory(updateKey)
          : updateKey
          ? inMemoryClaimedUpdateIds.has(updateKey)
          : false;
        const alreadyDone =
          ok ||
          inMem ||
          (await (deps?.isProcessedInFirestore
            ? deps.isProcessedInFirestore(update.update_id)
            : isTelegramUpdateProcessedInFirestore(update.update_id)));
        if (!alreadyDone) {
          break;
        }
        if (update.update_id >= highestId) {
          highestId = update.update_id;
          setLastId(highestId);
        }
      }
      return { status: 'ok' };
    }

    if (!data.ok) {
      return { status: 'api_error', error: data.description || 'Telegram getUpdates failed' };
    }
    return { status: 'ok' };
  } catch (err) {
    const safeMsg = sanitizeTelegramLog(err) || 'fetch failed';
    if (isTransientNetworkError(err)) {
      return { status: 'transient_error', error: safeMsg };
    }
    return { status: 'api_error', error: safeMsg };
  }
}

let consecutivePollerErrors = 0;
let nextAllowedPollTime = 0;

/**
 * Test-only helper to simulate a clean backend restart by clearing in-memory Telegram runtime maps.
 * Strictly a no-op outside test runtimes.
 */
export function resetTelegramRuntimeMemoryForTests(): void {
  if (!isTestRuntime) return;
  inFlightTelegramUpdates.clear();
  inMemoryClaimedUpdateIds.clear();
  inFlightCallbackQueryIds.clear();
  processedCallbackQueryIds.clear();
  inFlightStartChatIds.clear();
  processedStartMessageKeys.clear();
  lastProcessedStartByChat.clear();
  inFlightConfirmRecordIds.clear();
  pendingConfirmPrompts.clear();
  clearedSummaryMessageKeys.clear();
  trackedSalaryMessagesByRecordId.clear();
  for (const key of Object.keys(pendingDisputes)) {
    delete pendingDisputes[key];
  }
}

if (!isTestRuntime) {
  setInterval(async () => {
    if (isPollingTickRunning || Date.now() < nextAllowedPollTime) {
      return;
    }

    isPollingTickRunning = true;
    try {
      const outcome = await runTelegramPollerTick();
      if (outcome.status === 'ok' || outcome.status === 'skipped') {
        consecutivePollerErrors = 0;
        nextAllowedPollTime = 0;
      } else {
        consecutivePollerErrors++;
        const backoffMs = computePollerBackoffMs(consecutivePollerErrors);
        nextAllowedPollTime = Date.now() + backoffMs;
        if (outcome.status === 'api_error' && consecutivePollerErrors === 1) {
          console.warn('[Telegram Poller] API error:', outcome.error);
        } else if (outcome.status === 'transient_error' && consecutivePollerErrors % 5 === 0) {
          console.log(`[Telegram Poller] Network retry scheduled in ${Math.round(backoffMs / 1000)}s (${outcome.error})`);
        }
      }
    } catch (err) {
      consecutivePollerErrors++;
      nextAllowedPollTime = Date.now() + computePollerBackoffMs(consecutivePollerErrors);
      if (!isTransientNetworkError(err)) {
        console.warn('[Telegram Poller] Unexpected error:', sanitizeTelegramLog(err));
      }
    } finally {
      isPollingTickRunning = false;
    }
  }, 3500);

  startServer();
}
