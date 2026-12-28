import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeRetrySchedule, decide, transition } from '../src/core/stateMachine.ts';
import { validateAmountPaise } from '../src/core/money.ts';
import type { ReconciliationRow } from '../src/core/csv.ts';
import { isValidEmail, isValidOrderId, isValidPayerVpa } from '../src/core/validation.ts';
import { DEFAULT_CHECKOUT_ACCENT, normalizeHexColor } from '../src/core/theme.ts';
import { computeDailyTrends } from '../src/core/analytics.ts';
import type {
  ApiKeySummary,
  BankOutcome,
  CheckoutThemeSettings,
  CheckoutView,
  HourlyBucket,
  Merchant,
  OverviewMetrics,
  Payment,
  PaymentDetailResponse,
  PaymentLink,
  PaymentLinkState,
  PaymentStatus,
  ProofResult,
  ProofScenarioId,
  ProofTile,
  ReviewAction,
  ReviewCase,
  SimulatorConfig,
  StatusHistoryEntry,
  WebhookEventLog,
} from '../src/core/types.ts';
import { deriveCheckoutIdempotencyKey } from '../src/core/stateMachine.ts';
import { MockBankService, signWebhookBody } from './bank.ts';

interface StoredMerchant extends Merchant {
  passwordHash: string;
  userName: string;
  checkoutAccentColor?: string;
}

interface StoredApiKey {
  id: string;
  merchantId: string;
  prefix: string;
  keyHash: string;
  createdAt: string;
  revokedAt: string | null;
}

interface StoredPaymentLink {
  token: string;
  merchantId: string;
  orderId: string;
  amountPaise: number;
  note: string;
  expiresAt: string;
  attemptNumber: number;
  latestPaymentId: string | null;
  createdAt: string;
}

interface ContradictionPair {
  paymentId: string;
  firstLabel: string;
  firstTone: 'success' | 'error' | 'neutral';
  firstAt: string;
  firstPayload: string;
  secondLabel: string;
  secondTone: 'success' | 'error' | 'neutral';
  secondAt: string;
  secondPayload: string;
}

export interface CreatePaymentResult {
  httpStatus: number;
  replayed: boolean;
  body: Record<string, unknown>;
}

const DATA_DIR = path.resolve(process.cwd(), '.paylite-data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');

export const DEMO_MERCHANT_ID = 'mrc_lotus_books';
export const DEMO_EMAIL = 'anupriyaa@lotusbooks.in';
export const DEMO_PASSWORD = 'paylite-demo-password';
export const DEMO_API_KEY_PREFIX = 'sk_test_94d1e8';

export function hashSecret(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function computeRequestHash(input: {
  amountPaise: number;
  currency: string;
  orderId: string;
  payerVpa: string;
}): string {
  return hashSecret(
    `${input.amountPaise}|${input.currency.toUpperCase()}|${input.orderId.trim()}|${input.payerVpa.trim().toLowerCase()}`,
  );
}

export function verifyWebhookSignature(
  rawBody: string,
  timestampHeader: string,
  signatureHeader: string,
  secret: string,
  nowMs = Date.now(),
): { ok: true } | { ok: false; reason: 'BAD_SIGNATURE' | 'STALE_TIMESTAMP' } {
  const trimmedTs = timestampHeader.trim();
  if (!/^\d+$/.test(trimmedTs)) {
    return { ok: false, reason: 'STALE_TIMESTAMP' };
  }
  const ts = Number(trimmedTs);
  if (!Number.isSafeInteger(ts)) {
    return { ok: false, reason: 'STALE_TIMESTAMP' };
  }
  const ageMs = Math.abs(nowMs - ts * 1000);
  if (ageMs > 5 * 60 * 1000) {
    return { ok: false, reason: 'STALE_TIMESTAMP' };
  }
  const trimmedSig = signatureHeader.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(trimmedSig)) {
    return { ok: false, reason: 'BAD_SIGNATURE' };
  }
  const expectedHex = signWebhookBody(rawBody, trimmedTs, secret).toLowerCase();
  const providedBuf = Buffer.from(trimmedSig, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) {
    return { ok: false, reason: 'BAD_SIGNATURE' };
  }
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: 'BAD_SIGNATURE' };
  }
  return { ok: true };
}

export class PayLiteEngine {
  readonly bank = new MockBankService();
  readonly webhookSecret: string;
  readonly sessionSecret: string;

  private merchants = new Map<string, StoredMerchant>();
  private apiKeys = new Map<string, StoredApiKey>();
  private payments = new Map<string, Payment>();
  // Unique index (merchantId, idempotencyKey) -> paymentId
  private idempotencyIndex = new Map<string, string>();
  // Partial unique index (merchantId, orderId) WHERE status !== 'FAILED' -> paymentId
  private liveOrderIndex = new Map<string, string>();
  private history: StatusHistoryEntry[] = [];
  private webhookEvents = new Map<string, WebhookEventLog>();
  private webhookOrder: string[] = [];
  private paymentLinks = new Map<string, StoredPaymentLink>();
  private linkOrderIndex = new Map<string, string>(); // merchantId::orderId -> token
  private reviewActions: ReviewAction[] = [];
  private contradictions = new Map<string, ContradictionPair>();
  private internalProofApiKey: string = '';
  private workerTimer: ReturnType<typeof setInterval> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly skipDisk: boolean;

  constructor(options?: { webhookSecret?: string; sessionSecret?: string; skipDisk?: boolean }) {
    this.skipDisk = Boolean(options?.skipDisk);
    this.webhookSecret =
      options?.webhookSecret ||
      process.env.PAYLITE_WEBHOOK_SECRET ||
      crypto.randomBytes(32).toString('hex');
    this.sessionSecret =
      options?.sessionSecret ||
      process.env.PAYLITE_SESSION_SECRET ||
      crypto.randomBytes(32).toString('hex');

    this.bank.setWebhookSender(async (payload, opts) => {
      const repeats = opts?.repeatCount ?? 1;
      const eventId = opts?.eventId ?? payload.eventId;
      for (let i = 0; i < repeats; i++) {
        const ts = String(Math.floor(Date.now() / 1000));
        const rawBody = JSON.stringify({
          eventId,
          reference: payload.reference,
          outcome: opts?.overrideOutcome ?? payload.outcome,
          amountPaise: payload.amountPaise,
          debitRef: payload.debitRef,
          merchantId: payload.merchantId,
        });
        const sig = signWebhookBody(rawBody, ts, this.webhookSecret);
        this.receiveWebhook({
          rawBody,
          timestampHeader: ts,
          signatureHeader: sig,
        });
      }
    });

    if (!options?.skipDisk && this.loadFromDisk()) {
      if (this.merchants.has(DEMO_MERCHANT_ID) && !this.payments.has('pay_hist_d6_1')) {
        this.seedHistoricalDemoPayments(Date.now());
        this.schedulePersist();
      }
      this.ensureInternalProofKey();
    } else {
      this.seedDemoData();
      this.ensureInternalProofKey();
    }
  }

  private idemKey(merchantId: string, key: string): string {
    return `${merchantId}::${key}`;
  }

  private orderKey(merchantId: string, orderId: string): string {
    return `${merchantId}::${orderId.trim()}`;
  }

  private schedulePersist(): void {
    if (this.skipDisk || this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.saveToDisk();
    }, 150);
  }

  private saveToDisk(): void {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const snapshot = {
        merchants: Array.from(this.merchants.values()),
        apiKeys: Array.from(this.apiKeys.values()),
        payments: Array.from(this.payments.values()),
        history: this.history.slice(-1500),
        webhookEvents: this.webhookOrder.slice(-600).map((id) => this.webhookEvents.get(id)).filter(Boolean),
        paymentLinks: Array.from(this.paymentLinks.values()),
        reviewActions: this.reviewActions.slice(-300),
        contradictions: Array.from(this.contradictions.values()),
        bankDebits: Array.from(this.bank.debits.values()),
        bankRequestLog: this.bank.requestLog.slice(-1500),
        simulatorConfig: this.bank.getConfig(),
      };
      const tmpFile = `${DATA_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmpFile, DATA_FILE);
    } catch {
      // Ignore write failures in read-only sandboxes
    }
  }

  private loadFromDisk(): boolean {
    try {
      if (!fs.existsSync(DATA_FILE)) return false;
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.merchants) || data.merchants.length === 0) return false;
      for (const m of data.merchants) this.merchants.set(m.id, m);
      for (const k of data.apiKeys ?? []) this.apiKeys.set(k.id, k);
      for (const p of data.payments ?? []) {
        this.payments.set(p.id, p);
        this.idempotencyIndex.set(this.idemKey(p.merchantId, p.idempotencyKey), p.id);
        if (p.status !== 'FAILED') {
          this.liveOrderIndex.set(this.orderKey(p.merchantId, p.orderId), p.id);
        }
      }
      this.history = Array.isArray(data.history) ? data.history : [];
      for (const w of data.webhookEvents ?? []) {
        this.webhookEvents.set(w.eventId, w);
        this.webhookOrder.push(w.eventId);
      }
      for (const l of data.paymentLinks ?? []) {
        this.paymentLinks.set(l.token, l);
        this.linkOrderIndex.set(this.orderKey(l.merchantId, l.orderId), l.token);
      }
      this.reviewActions = Array.isArray(data.reviewActions) ? data.reviewActions : [];
      for (const c of data.contradictions ?? []) {
        this.contradictions.set(c.paymentId, c);
      }
      for (const d of data.bankDebits ?? []) {
        this.bank.debits.set(d.reference, d);
      }
      if (Array.isArray(data.bankRequestLog)) {
        this.bank.requestLog.push(...data.bankRequestLog);
      }
      if (data.simulatorConfig) {
        this.bank.updateConfig(data.simulatorConfig);
      }
      return true;
    } catch {
      return false;
    }
  }

  private ensureInternalProofKey(): void {
    // Keep a server-only internal API key for executing real loopback HTTP Proof Lab tests
    const rawKey = `sk_test_proof_${crypto.randomBytes(12).toString('hex')}`;
    this.internalProofApiKey = rawKey;
    const keyId = 'key_internal_proof';
    this.apiKeys.set(keyId, {
      id: keyId,
      merchantId: DEMO_MERCHANT_ID,
      prefix: `${rawKey.slice(0, 14)}...`,
      keyHash: hashSecret(rawKey),
      createdAt: new Date().toISOString(),
      revokedAt: null,
    });
  }

  startWorker(): void {
    if (this.workerTimer) return;
    this.workerTimer = setInterval(() => {
      void this.runRetryWorkerTick();
    }, 1000);
    if (typeof this.workerTimer.unref === 'function') {
      this.workerTimer.unref();
    }
  }

  stopWorker(): void {
    if (this.workerTimer) {
      clearInterval(this.workerTimer);
      this.workerTimer = null;
    }
  }

  // ---------------- Seed Data (Lotus Books / Anupriyaa) ----------------
  private seedDemoData(): void {
    const now = Date.now();
    const min = 60_000;
    const hr = 60 * min;

    const demoMerchant: StoredMerchant = {
      id: DEMO_MERCHANT_ID,
      name: 'Lotus Books',
      email: DEMO_EMAIL,
      userName: 'Anupriyaa',
      passwordHash: hashPassword(DEMO_PASSWORD),
      createdAt: new Date(now - 14 * 24 * hr).toISOString(),
    };
    this.merchants.set(demoMerchant.id, demoMerchant);

    // Seed two display API keys (hashed only; raw secrets never stored)
    this.apiKeys.set('key_seed_1', {
      id: 'key_seed_1',
      merchantId: DEMO_MERCHANT_ID,
      prefix: 'sk_test_94d1e8...',
      keyHash: hashSecret('seed-only-non-secret-1-' + crypto.randomUUID()),
      createdAt: new Date(now - 2 * hr).toISOString(),
      revokedAt: null,
    });
    this.apiKeys.set('key_seed_2', {
      id: 'key_seed_2',
      merchantId: DEMO_MERCHANT_ID,
      prefix: 'sk_test_31a0bc...',
      keyHash: hashSecret('seed-only-non-secret-2-' + crypto.randomUUID()),
      createdAt: new Date(now - 6 * 24 * hr).toISOString(),
      revokedAt: null,
    });

    const addSeededPayment = (p: {
      id: string;
      orderId: string;
      idempotencyKey: string;
      amountPaise: number;
      payerVpa: string;
      note: string;
      status: PaymentStatus;
      needsReview?: boolean;
      reviewReason?: string | null;
      checkCount?: number;
      webhookCount?: number;
      verifiedWebhookCount?: number;
      debitRef?: string | null;
      createdOffsetMs: number;
      timeline: Array<{
        fromStatus: PaymentStatus | null;
        toStatus: PaymentStatus;
        event: string;
        source: StatusHistoryEntry['source'];
        title: string;
        detail: string;
        badgeNote?: string;
        offsetMs: number;
      }>;
    }) => {
      const createdAt = new Date(now - p.createdOffsetMs).toISOString();
      const requestHash = computeRequestHash({
        amountPaise: p.amountPaise,
        currency: 'INR',
        orderId: p.orderId,
        payerVpa: p.payerVpa,
      });
      const payment: Payment = {
        id: p.id,
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: p.idempotencyKey,
        requestHash,
        orderId: p.orderId,
        amountPaise: p.amountPaise,
        currency: 'INR',
        payerVpa: p.payerVpa,
        note: p.note,
        status: p.status,
        needsReview: p.needsReview ?? false,
        reviewReason: p.reviewReason ?? null,
        checkCount: p.checkCount ?? 0,
        nextCheckAt: p.status === 'PENDING' ? new Date(now + 10 * min).toISOString() : null,
        webhookCount: p.webhookCount ?? 0,
        verifiedWebhookCount: p.verifiedWebhookCount ?? 0,
        debitRef: p.debitRef ?? null,
        createdAt,
        updatedAt: new Date(now - p.createdOffsetMs + 12_000).toISOString(),
      };
      this.payments.set(payment.id, payment);
      this.idempotencyIndex.set(this.idemKey(DEMO_MERCHANT_ID, payment.idempotencyKey), payment.id);
      if (payment.status !== 'FAILED') {
        this.liveOrderIndex.set(this.orderKey(DEMO_MERCHANT_ID, payment.orderId), payment.id);
      }
      if (payment.debitRef) {
        this.bank.debits.set(payment.id, {
          reference: payment.id,
          amountPaise: payment.amountPaise,
          payerVpa: payment.payerVpa,
          outcome: payment.status === 'FAILED' ? 'DECLINED' : 'APPROVED',
          debitRef: payment.debitRef,
          createdAt,
        });
      }
      for (let i = 0; i < p.timeline.length; i++) {
        const entry = p.timeline[i];
        this.history.push({
          id: `hst_${p.id}_${i}`,
          paymentId: payment.id,
          fromStatus: entry.fromStatus,
          toStatus: entry.toStatus,
          event: entry.event,
          source: entry.source,
          title: entry.title,
          detail: entry.detail,
          badgeNote: entry.badgeNote,
          at: new Date(now - p.createdOffsetMs + entry.offsetMs).toISOString(),
        });
      }
    };

    // Flagship detailed payment ORD-1042 matching Screen 3
    addSeededPayment({
      id: 'pay_9f82a1c4e710',
      orderId: 'ORD-1042',
      idempotencyKey: 'ORD-1042-attempt-1',
      amountPaise: 49900,
      payerVpa: 'slow@paylite',
      note: 'Hardcover edition — Order ORD-1042',
      status: 'SUCCEEDED',
      checkCount: 1,
      webhookCount: 1,
      verifiedWebhookCount: 1,
      debitRef: 'bnk_74a92f1e',
      createdOffsetMs: 14 * min,
      timeline: [
        {
          fromStatus: null,
          toStatus: 'CREATED',
          event: 'CREATED',
          source: 'api',
          title: 'Created',
          detail: 'Payment row committed with idempotency key ORD-1042-attempt-1.',
          offsetMs: 0,
        },
        {
          fromStatus: 'CREATED',
          toStatus: 'PENDING',
          event: 'SENT_TO_BANK',
          source: 'api',
          title: 'Pending, sent to bank',
          detail: 'Committed Pending before calling bank with reference pay_9f82a1c4e710.',
          offsetMs: 36,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'PENDING',
          event: 'BANK_TIMED_OUT',
          source: 'bank_response',
          title: 'Bank timed out',
          detail: 'No response within 3,000 ms read timeout. Scheduled retry check.',
          badgeNote: 'A timeout is not a failure',
          offsetMs: 3038,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'PENDING',
          event: 'STATUS_CHECK',
          source: 'retry_worker',
          title: 'Status check 1: still processing',
          detail: 'Retry worker checked bank status; next check scheduled.',
          offsetMs: 8116,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'PENDING',
          event: 'WEBHOOK_VERIFIED',
          source: 'webhook',
          title: 'Webhook received, signature verified',
          detail: 'HMAC-SHA256 verified over raw body. Event evt_4019a8 recorded.',
          offsetMs: 11984,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'SUCCEEDED',
          event: 'BANK_APPROVED',
          source: 'webhook',
          title: 'Succeeded',
          detail: 'Conditional update applied; 1 bank debit confirmed.',
          offsetMs: 11991,
        },
      ],
    });

    // Pending payment > 5 mins (for Needs attention)
    addSeededPayment({
      id: 'pay_7c31b0e2a419',
      orderId: 'ORD-1041',
      idempotencyKey: 'ORD-1041-attempt-1',
      amountPaise: 85000,
      payerVpa: 'silent@paylite',
      note: 'Paperback bundle — Order ORD-1041',
      status: 'PENDING',
      checkCount: 2,
      debitRef: 'bnk_31b0e2c4',
      createdOffsetMs: 21 * min,
      timeline: [
        {
          fromStatus: null,
          toStatus: 'CREATED',
          event: 'CREATED',
          source: 'api',
          title: 'Created',
          detail: 'Payment row committed with idempotency key ORD-1041-attempt-1.',
          offsetMs: 0,
        },
        {
          fromStatus: 'CREATED',
          toStatus: 'PENDING',
          event: 'SENT_TO_BANK',
          source: 'api',
          title: 'Pending, sent to bank',
          detail: 'Committed Pending before calling bank.',
          offsetMs: 28,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'PENDING',
          event: 'BANK_TIMED_OUT',
          source: 'bank_response',
          title: 'Bank timed out',
          detail: 'Bank went silent. Scheduled retry worker check.',
          badgeNote: 'A timeout is not a failure',
          offsetMs: 3040,
        },
      ],
    });

    // Failed (explicit bank decline)
    addSeededPayment({
      id: 'pay_4a19d8f1c902',
      orderId: 'ORD-1040',
      idempotencyKey: 'ORD-1040-attempt-1',
      amountPaise: 149900,
      payerVpa: 'decline@paylite',
      note: 'Illustrated atlas — Order ORD-1040',
      status: 'FAILED',
      debitRef: 'bnk_4a19d8f1',
      createdOffsetMs: 27 * min,
      timeline: [
        {
          fromStatus: null,
          toStatus: 'CREATED',
          event: 'CREATED',
          source: 'api',
          title: 'Created',
          detail: 'Payment row committed with idempotency key ORD-1040-attempt-1.',
          offsetMs: 0,
        },
        {
          fromStatus: 'CREATED',
          toStatus: 'PENDING',
          event: 'SENT_TO_BANK',
          source: 'api',
          title: 'Pending, sent to bank',
          detail: 'Committed Pending before calling bank.',
          offsetMs: 22,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'FAILED',
          event: 'BANK_DECLINED',
          source: 'bank_response',
          title: 'Failed',
          detail: 'Bank explicitly declined the payment. No money was taken.',
          offsetMs: 280,
        },
      ],
    });

    // Second Pending payment > 5 mins
    addSeededPayment({
      id: 'pay_2b88c3a0f114',
      orderId: 'ORD-1039',
      idempotencyKey: 'ORD-1039-attempt-1',
      amountPaise: 240000,
      payerVpa: 'silent@paylite',
      note: 'Collector box set — Order ORD-1039',
      status: 'PENDING',
      checkCount: 3,
      debitRef: 'bnk_2b88c3a0',
      createdOffsetMs: 29 * min,
      timeline: [
        {
          fromStatus: null,
          toStatus: 'CREATED',
          event: 'CREATED',
          source: 'api',
          title: 'Created',
          detail: 'Payment row committed with idempotency key ORD-1039-attempt-1.',
          offsetMs: 0,
        },
        {
          fromStatus: 'CREATED',
          toStatus: 'PENDING',
          event: 'SENT_TO_BANK',
          source: 'api',
          title: 'Pending, sent to bank',
          detail: 'Committed Pending before calling bank.',
          offsetMs: 25,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'PENDING',
          event: 'BANK_TIMED_OUT',
          source: 'bank_response',
          title: 'Bank timed out',
          detail: 'Bank went silent after accepting request.',
          badgeNote: 'A timeout is not a failure',
          offsetMs: 3020,
        },
      ],
    });

    // Contradiction case ORD-1038 (open in Review queue!)
    const flipFirstAt = new Date(now - 38 * min).toISOString();
    const flipSecondAt = new Date(now - 38 * min + 4000).toISOString();
    addSeededPayment({
      id: 'pay_6e52f1b9d203',
      orderId: 'ORD-1038',
      idempotencyKey: 'ORD-1038-attempt-1',
      amountPaise: 125000,
      payerVpa: 'flip@paylite',
      note: 'Archival notebooks — Order ORD-1038',
      status: 'SUCCEEDED',
      needsReview: true,
      reviewReason: 'Bank said approved, then declined',
      webhookCount: 1,
      verifiedWebhookCount: 1,
      debitRef: 'bnk_88210',
      createdOffsetMs: 38 * min,
      timeline: [
        {
          fromStatus: null,
          toStatus: 'CREATED',
          event: 'CREATED',
          source: 'api',
          title: 'Created',
          detail: 'Payment row committed with idempotency key ORD-1038-attempt-1.',
          offsetMs: 0,
        },
        {
          fromStatus: 'CREATED',
          toStatus: 'PENDING',
          event: 'SENT_TO_BANK',
          source: 'api',
          title: 'Pending, sent to bank',
          detail: 'Committed Pending before calling bank.',
          offsetMs: 20,
        },
        {
          fromStatus: 'PENDING',
          toStatus: 'SUCCEEDED',
          event: 'BANK_APPROVED',
          source: 'bank_response',
          title: 'Succeeded',
          detail: 'Bank approved debit ref bnk_88210.',
          offsetMs: 210,
        },
        {
          fromStatus: 'SUCCEEDED',
          toStatus: 'SUCCEEDED',
          event: 'CONTRADICTION_FLAGGED',
          source: 'webhook',
          title: 'Flagged for review',
          detail: 'Webhook evt_99142 reported DECLINED after APPROVED. Kept Succeeded and queued for review.',
          offsetMs: 4000,
        },
      ],
    });
    this.contradictions.set('pay_6e52f1b9d203', {
      paymentId: 'pay_6e52f1b9d203',
      firstLabel: 'First bank message',
      firstTone: 'success',
      firstAt: flipFirstAt,
      firstPayload: JSON.stringify({ outcome: 'APPROVED', debitRef: 'bnk_88210' }),
      secondLabel: 'Second bank message (webhook)',
      secondTone: 'error',
      secondAt: flipSecondAt,
      secondPayload: JSON.stringify({ outcome: 'DECLINED', eventId: 'evt_99142' }),
    });

    // Additional realistic payments across all statuses
    const extraPayments: Array<{
      id: string;
      orderId: string;
      amountPaise: number;
      payerVpa: string;
      note: string;
      status: PaymentStatus;
      offsetMs: number;
      webhooks?: number;
    }> = [
      { id: 'pay_1d40a7c3b812', orderId: 'ORD-1037', amountPaise: 320000, payerVpa: 'success@paylite', note: 'Annual book club pass', status: 'SUCCEEDED', offsetMs: 52 * min },
      { id: 'pay_8f91e2d4a509', orderId: 'ORD-1036', amountPaise: 75000, payerVpa: 'repeat@paylite', note: 'Fountain pen set', status: 'SUCCEEDED', offsetMs: 74 * min, webhooks: 5 },
      { id: 'pay_3c74b9a1f218', orderId: 'ORD-1035', amountPaise: 29900, payerVpa: 'arjun@paylite', note: 'Pocket poetry edition', status: 'CREATED', offsetMs: 92 * min },
      { id: 'pay_5a20d6e8c741', orderId: 'ORD-1034', amountPaise: 1250000, payerVpa: 'lost@paylite', note: 'Library reference set', status: 'SUCCEEDED', offsetMs: 3 * hr },
      { id: 'pay_0e13f4b2d904', orderId: 'ORD-1033', amountPaise: 64000, payerVpa: 'decline@paylite', note: 'Stationery kit', status: 'FAILED', offsetMs: 4 * hr },
      { id: 'pay_a41b8e2f0011', orderId: 'ORD-1032', amountPaise: 425000, payerVpa: 'success@paylite', note: 'Signed monograph', status: 'SUCCEEDED', offsetMs: 5 * hr },
      { id: 'pay_b92c7d1a0022', orderId: 'ORD-1031', amountPaise: 185000, payerVpa: 'kavya@paylite', note: 'Design anthology', status: 'SUCCEEDED', offsetMs: 6 * hr },
      { id: 'pay_c73d6e4b0033', orderId: 'ORD-1030', amountPaise: 980000, payerVpa: 'meera@paylite', note: 'Bookstore wholesale order', status: 'SUCCEEDED', offsetMs: 8 * hr },
      { id: 'pay_d54e5f3c0044', orderId: 'ORD-1029', amountPaise: 840000, payerVpa: 'rohan@paylite', note: 'Art print folio', status: 'SUCCEEDED', offsetMs: 11 * hr },
      { id: 'pay_e65f4a2d0055', orderId: 'ORD-1028', amountPaise: 65000, payerVpa: 'decline@paylite', note: 'Canvas tote bag', status: 'FAILED', offsetMs: 26 * hr },
    ];
    for (const ep of extraPayments) {
      addSeededPayment({
        id: ep.id,
        orderId: ep.orderId,
        idempotencyKey: `${ep.orderId}-attempt-1`,
        amountPaise: ep.amountPaise,
        payerVpa: ep.payerVpa,
        note: ep.note,
        status: ep.status,
        webhookCount: ep.webhooks ?? (ep.status === 'SUCCEEDED' ? 1 : 0),
        verifiedWebhookCount: ep.webhooks ? 1 : ep.status === 'SUCCEEDED' ? 1 : 0,
        debitRef: ep.status === 'CREATED' ? null : `bnk_${ep.id.slice(4, 12)}`,
        createdOffsetMs: ep.offsetMs,
        timeline: [
          {
            fromStatus: null,
            toStatus: 'CREATED',
            event: 'CREATED',
            source: 'api',
            title: 'Created',
            detail: `Payment row committed with idempotency key ${ep.orderId}-attempt-1.`,
            offsetMs: 0,
          },
          ...(ep.status === 'CREATED'
            ? []
            : [
                {
                  fromStatus: 'CREATED' as PaymentStatus,
                  toStatus: 'PENDING' as PaymentStatus,
                  event: 'SENT_TO_BANK',
                  source: 'api' as const,
                  title: 'Pending, sent to bank',
                  detail: `Committed Pending before calling bank with reference ${ep.id}.`,
                  offsetMs: 30,
                },
                {
                  fromStatus: 'PENDING' as PaymentStatus,
                  toStatus: ep.status,
                  event: ep.status === 'SUCCEEDED' ? 'BANK_APPROVED' : 'BANK_DECLINED',
                  source: 'bank_response' as const,
                  title: ep.status === 'SUCCEEDED' ? 'Succeeded' : 'Failed',
                  detail:
                    ep.status === 'SUCCEEDED'
                      ? 'Conditional update applied; 1 bank debit confirmed.'
                      : 'Bank explicitly declined payment.',
                  offsetMs: 240,
                },
              ]),
        ],
      });
    }

    // Seed Webhook Events matching seeded payments
    const seedWebhooks: WebhookEventLog[] = [
      {
        eventId: 'evt_4019a8',
        merchantId: DEMO_MERCHANT_ID,
        paymentId: 'pay_9f82a1c4e710',
        outcome: 'APPROVED',
        amountPaise: 49900,
        signatureStatus: 'VERIFIED',
        disposition: 'APPLIED',
        timestampHeader: String(Math.floor((now - 14 * min) / 1000)),
        rawPayload: JSON.stringify({ eventId: 'evt_4019a8', reference: 'pay_9f82a1c4e710', outcome: 'APPROVED', amountPaise: 49900 }),
        receivedAt: new Date(now - 14 * min + 12_000).toISOString(),
      },
      {
        eventId: 'evt_99142',
        merchantId: DEMO_MERCHANT_ID,
        paymentId: 'pay_6e52f1b9d203',
        outcome: 'DECLINED',
        amountPaise: 125000,
        signatureStatus: 'VERIFIED',
        disposition: 'CONTRADICTION',
        timestampHeader: String(Math.floor((now - 38 * min) / 1000)),
        rawPayload: JSON.stringify({ eventId: 'evt_99142', reference: 'pay_6e52f1b9d203', outcome: 'DECLINED', amountPaise: 125000 }),
        receivedAt: flipSecondAt,
      },
      {
        eventId: 'evt_7718b2',
        merchantId: DEMO_MERCHANT_ID,
        paymentId: 'pay_8f91e2d4a509',
        outcome: 'APPROVED',
        amountPaise: 75000,
        signatureStatus: 'VERIFIED',
        disposition: 'DUPLICATE',
        timestampHeader: String(Math.floor((now - 74 * min) / 1000)),
        rawPayload: JSON.stringify({ eventId: 'evt_7718b2', reference: 'pay_8f91e2d4a509', outcome: 'APPROVED', amountPaise: 75000 }),
        receivedAt: new Date(now - 74 * min + 4000).toISOString(),
      },
      {
        eventId: 'evt_7718b2_init',
        merchantId: DEMO_MERCHANT_ID,
        paymentId: 'pay_8f91e2d4a509',
        outcome: 'APPROVED',
        amountPaise: 75000,
        signatureStatus: 'VERIFIED',
        disposition: 'APPLIED',
        timestampHeader: String(Math.floor((now - 74 * min) / 1000)),
        rawPayload: JSON.stringify({ eventId: 'evt_7718b2', reference: 'pay_8f91e2d4a509', outcome: 'APPROVED', amountPaise: 75000 }),
        receivedAt: new Date(now - 74 * min + 1200).toISOString(),
      },
    ];
    for (const wh of seedWebhooks) {
      this.webhookEvents.set(wh.eventId, wh);
      this.webhookOrder.push(wh.eventId);
    }

    // Seed Payment Links matching Screen 4
    const seedLinks: StoredPaymentLink[] = [
      {
        token: 'lnk_84c1a9f2',
        merchantId: DEMO_MERCHANT_ID,
        orderId: 'ORD-1043',
        amountPaise: 119900,
        note: 'Hardcover collector edition',
        expiresAt: new Date(now + 24 * hr).toISOString(),
        attemptNumber: 1,
        latestPaymentId: null,
        createdAt: new Date(now - 6 * min).toISOString(),
      },
      {
        token: 'lnk_73b2c8e1',
        merchantId: DEMO_MERCHANT_ID,
        orderId: 'ORD-1041',
        amountPaise: 85000,
        note: 'Paperback bundle',
        expiresAt: new Date(now + 22 * hr).toISOString(),
        attemptNumber: 1,
        latestPaymentId: 'pay_7c31b0e2a419',
        createdAt: new Date(now - 22 * min).toISOString(),
      },
      {
        token: 'lnk_62a3d7f0',
        merchantId: DEMO_MERCHANT_ID,
        orderId: 'ORD-1042',
        amountPaise: 49900,
        note: 'Hardcover edition',
        expiresAt: new Date(now + 20 * hr).toISOString(),
        attemptNumber: 1,
        latestPaymentId: 'pay_9f82a1c4e710',
        createdAt: new Date(now - 16 * min).toISOString(),
      },
      {
        token: 'lnk_11e9a4b7',
        merchantId: DEMO_MERCHANT_ID,
        orderId: 'ORD-1028',
        amountPaise: 65000,
        note: 'Canvas tote bag',
        expiresAt: new Date(now - 2 * hr).toISOString(),
        attemptNumber: 1,
        latestPaymentId: null,
        createdAt: new Date(now - 26 * hr).toISOString(),
      },
    ];
    for (const l of seedLinks) {
      this.paymentLinks.set(l.token, l);
      this.linkOrderIndex.set(this.orderKey(l.merchantId, l.orderId), l.token);
    }

    this.seedHistoricalDemoPayments(now);
  }

  private seedHistoricalDemoPayments(now: number): void {
    const day = 24 * 60 * 60 * 1000;
    const hr = 60 * 60 * 1000;
    const historical: Array<{
      id: string;
      orderId: string;
      amountPaise: number;
      payerVpa: string;
      note: string;
      status: PaymentStatus;
      offsetMs: number;
    }> = [
      // Day -6 (19 Dec)
      { id: 'pay_hist_d6_1', orderId: 'ORD-1010', amountPaise: 780000, payerVpa: 'arjun@paylite', note: 'School library order', status: 'SUCCEEDED', offsetMs: 6 * day + 2 * hr },
      { id: 'pay_hist_d6_2', orderId: 'ORD-1011', amountPaise: 420000, payerVpa: 'meera@paylite', note: 'Fiction hardcover bundle', status: 'SUCCEEDED', offsetMs: 6 * day + 5 * hr },
      { id: 'pay_hist_d6_3', orderId: 'ORD-1012', amountPaise: 195000, payerVpa: 'decline@paylite', note: 'Art monograph', status: 'FAILED', offsetMs: 6 * day + 7 * hr },
      // Day -5 (20 Dec)
      { id: 'pay_hist_d5_1', orderId: 'ORD-1013', amountPaise: 1120000, payerVpa: 'kavya@paylite', note: 'Collector edition set', status: 'SUCCEEDED', offsetMs: 5 * day + 1 * hr },
      { id: 'pay_hist_d5_2', orderId: 'ORD-1014', amountPaise: 640000, payerVpa: 'success@paylite', note: 'Design reference pack', status: 'SUCCEEDED', offsetMs: 5 * day + 4 * hr },
      { id: 'pay_hist_d5_3', orderId: 'ORD-1015', amountPaise: 290000, payerVpa: 'slow@paylite', note: 'Notebook subscription', status: 'SUCCEEDED', offsetMs: 5 * day + 6 * hr },
      // Day -4 (21 Dec)
      { id: 'pay_hist_d4_1', orderId: 'ORD-1016', amountPaise: 510000, payerVpa: 'rohan@paylite', note: 'Poetry anthology', status: 'SUCCEEDED', offsetMs: 4 * day + 2 * hr },
      { id: 'pay_hist_d4_2', orderId: 'ORD-1017', amountPaise: 360000, payerVpa: 'decline@paylite', note: 'History volume II', status: 'FAILED', offsetMs: 4 * day + 5 * hr },
      { id: 'pay_hist_d4_3', orderId: 'ORD-1018', amountPaise: 890000, payerVpa: 'repeat@paylite', note: 'Corporate gifting order', status: 'SUCCEEDED', offsetMs: 4 * day + 8 * hr },
      // Day -3 (22 Dec)
      { id: 'pay_hist_d3_1', orderId: 'ORD-1019', amountPaise: 1450000, payerVpa: 'success@paylite', note: 'University bookshop restock', status: 'SUCCEEDED', offsetMs: 3 * day + 1 * hr },
      { id: 'pay_hist_d3_2', orderId: 'ORD-1020', amountPaise: 760000, payerVpa: 'lost@paylite', note: 'Illustrated classics', status: 'SUCCEEDED', offsetMs: 3 * day + 4 * hr },
      { id: 'pay_hist_d3_3', orderId: 'ORD-1021', amountPaise: 480000, payerVpa: 'silent@paylite', note: 'Annual journal pack', status: 'SUCCEEDED', offsetMs: 3 * day + 7 * hr },
      // Day -2 (23 Dec)
      { id: 'pay_hist_d2_1', orderId: 'ORD-1022', amountPaise: 960000, payerVpa: 'meera@paylite', note: 'Architecture compendium', status: 'SUCCEEDED', offsetMs: 2 * day + 2 * hr },
      { id: 'pay_hist_d2_2', orderId: 'ORD-1023', amountPaise: 1210000, payerVpa: 'arjun@paylite', note: 'Festival bundle order', status: 'SUCCEEDED', offsetMs: 2 * day + 5 * hr },
      { id: 'pay_hist_d2_3', orderId: 'ORD-1024', amountPaise: 225000, payerVpa: 'decline@paylite', note: 'Stationery gift box', status: 'FAILED', offsetMs: 2 * day + 6 * hr },
      { id: 'pay_hist_d2_4', orderId: 'ORD-1025', amountPaise: 540000, payerVpa: 'kavya@paylite', note: 'Paperback bestseller pack', status: 'SUCCEEDED', offsetMs: 2 * day + 8 * hr },
    ];

    for (const hp of historical) {
      if (this.payments.has(hp.id)) continue;
      const createdAt = new Date(now - hp.offsetMs).toISOString();
      const payment: Payment = {
        id: hp.id,
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: `${hp.orderId}-attempt-1`,
        requestHash: computeRequestHash({
          amountPaise: hp.amountPaise,
          currency: 'INR',
          orderId: hp.orderId,
          payerVpa: hp.payerVpa,
        }),
        orderId: hp.orderId,
        amountPaise: hp.amountPaise,
        currency: 'INR',
        payerVpa: hp.payerVpa,
        note: hp.note,
        status: hp.status,
        needsReview: false,
        reviewReason: null,
        checkCount: hp.payerVpa === 'silent@paylite' ? 1 : 0,
        nextCheckAt: null,
        webhookCount: hp.status === 'SUCCEEDED' ? 1 : 0,
        verifiedWebhookCount: hp.status === 'SUCCEEDED' ? 1 : 0,
        debitRef: `bnk_${hp.id.slice(4)}`,
        createdAt,
        updatedAt: new Date(now - hp.offsetMs + 4000).toISOString(),
      };
      this.payments.set(payment.id, payment);
      this.idempotencyIndex.set(this.idemKey(DEMO_MERCHANT_ID, payment.idempotencyKey), payment.id);
      if (payment.status !== 'FAILED') {
        this.liveOrderIndex.set(this.orderKey(DEMO_MERCHANT_ID, payment.orderId), payment.id);
      }
      if (payment.debitRef) {
        this.bank.debits.set(payment.id, {
          reference: payment.id,
          amountPaise: payment.amountPaise,
          payerVpa: payment.payerVpa,
          outcome: payment.status === 'FAILED' ? 'DECLINED' : 'APPROVED',
          debitRef: payment.debitRef,
          createdAt,
        });
      }
      this.history.push(
        {
          id: `hst_${hp.id}_0`,
          paymentId: payment.id,
          fromStatus: null,
          toStatus: 'CREATED',
          event: 'CREATED',
          source: 'api',
          title: 'Created',
          detail: `Payment row committed with idempotency key ${hp.orderId}-attempt-1.`,
          at: createdAt,
        },
        {
          id: `hst_${hp.id}_1`,
          paymentId: payment.id,
          fromStatus: 'CREATED',
          toStatus: 'PENDING',
          event: 'SENT_TO_BANK',
          source: 'api',
          title: 'Pending, sent to bank',
          detail: `Committed Pending before calling bank with reference ${hp.id}.`,
          at: new Date(now - hp.offsetMs + 40).toISOString(),
        },
        {
          id: `hst_${hp.id}_2`,
          paymentId: payment.id,
          fromStatus: 'PENDING',
          toStatus: hp.status,
          event: hp.status === 'SUCCEEDED' ? 'BANK_APPROVED' : 'BANK_DECLINED',
          source: 'bank_response',
          title: hp.status === 'SUCCEEDED' ? 'Succeeded' : 'Failed',
          detail:
            hp.status === 'SUCCEEDED'
              ? 'Conditional update applied; 1 bank debit confirmed.'
              : 'Bank explicitly declined payment.',
          at: new Date(now - hp.offsetMs + 320).toISOString(),
        },
      );
    }
  }

  // ---------------- Auth & Merchants ----------------
  getMerchant(merchantId: string): StoredMerchant | null {
    return this.merchants.get(merchantId) ?? null;
  }

  getDemoMerchant(): StoredMerchant {
    return this.merchants.get(DEMO_MERCHANT_ID)!;
  }

  getCheckoutTheme(merchantId: string): CheckoutThemeSettings {
    const merchant = this.merchants.get(merchantId);
    const raw = merchant?.checkoutAccentColor;
    if (raw) {
      const normalized = normalizeHexColor(raw);
      if (normalized.ok) {
        return { accentColor: normalized.hex };
      }
    }
    return { accentColor: DEFAULT_CHECKOUT_ACCENT };
  }

  updateCheckoutTheme(
    merchantId: string,
    accentColor: string,
  ): { ok: true; theme: CheckoutThemeSettings } | { ok: false; status: number; error: string } {
    const merchant = this.merchants.get(merchantId);
    if (!merchant) {
      return { ok: false, status: 404, error: 'Merchant not found.' };
    }
    const normalized = normalizeHexColor(accentColor);
    if (!normalized.ok) {
      return { ok: false, status: 400, error: normalized.error };
    }
    merchant.checkoutAccentColor = normalized.hex;
    this.schedulePersist();
    return { ok: true, theme: { accentColor: normalized.hex } };
  }

  authenticateMerchant(email: string, password: string): StoredMerchant | null {
    const normalized = email.trim().toLowerCase();
    for (const m of this.merchants.values()) {
      if (m.email.toLowerCase() === normalized && verifyPassword(password, m.passwordHash)) {
        return m;
      }
    }
    return null;
  }

  createMerchant(input: {
    businessName: string;
    email: string;
    password: string;
  }): { ok: true; merchant: StoredMerchant; rawApiKey: string } | { ok: false; status: number; error: string } {
    const businessName = input.businessName.trim();
    const email = input.email.trim().toLowerCase();
    const password = input.password;

    if (businessName.length < 2) {
      return { ok: false, status: 400, error: 'Business name must be at least 2 characters.' };
    }
    if (!isValidEmail(email)) {
      return { ok: false, status: 400, error: 'Enter a valid email address.' };
    }
    if (password.length < 8) {
      return { ok: false, status: 400, error: 'Password must be at least 8 characters.' };
    }
    for (const existing of this.merchants.values()) {
      if (existing.email.toLowerCase() === email) {
        return { ok: false, status: 409, error: 'An account with this email already exists.' };
      }
    }

    const id = `mrc_${crypto.randomBytes(6).toString('hex')}`;
    const merchant: StoredMerchant = {
      id,
      name: businessName,
      email,
      userName: businessName.split(/\s+/)[0] || 'Owner',
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    };
    this.merchants.set(id, merchant);
    const createdKey = this.createApiKey(id);
    this.schedulePersist();
    return { ok: true, merchant, rawApiKey: createdKey.rawKey };
  }

  resolveMerchantByApiKey(rawKey: string | undefined): StoredMerchant | null {
    if (!rawKey || !rawKey.startsWith('sk_test_')) return null;
    const hash = hashSecret(rawKey.trim());
    for (const k of this.apiKeys.values()) {
      if (k.keyHash === hash && k.revokedAt === null) {
        return this.merchants.get(k.merchantId) ?? null;
      }
    }
    return null;
  }

  listApiKeys(merchantId: string): ApiKeySummary[] {
    return Array.from(this.apiKeys.values())
      .filter((k) => k.merchantId === merchantId && k.id !== 'key_internal_proof')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((k) => ({
        id: k.id,
        prefix: k.prefix,
        createdAt: k.createdAt,
        revokedAt: k.revokedAt,
      }));
  }

  createApiKey(merchantId: string): { summary: ApiKeySummary; rawKey: string } {
    const rawKey = `sk_test_${crypto.randomBytes(16).toString('hex')}`;
    const id = `key_${crypto.randomBytes(6).toString('hex')}`;
    const record: StoredApiKey = {
      id,
      merchantId,
      prefix: `${rawKey.slice(0, 14)}...`,
      keyHash: hashSecret(rawKey),
      createdAt: new Date().toISOString(),
      revokedAt: null,
    };
    this.apiKeys.set(id, record);
    this.schedulePersist();
    return {
      summary: {
        id: record.id,
        prefix: record.prefix,
        createdAt: record.createdAt,
        revokedAt: record.revokedAt,
      },
      rawKey,
    };
  }

  revokeApiKey(merchantId: string, keyId: string): ApiKeySummary | null {
    const key = this.apiKeys.get(keyId);
    if (!key || key.merchantId !== merchantId || key.id === 'key_internal_proof') return null;
    key.revokedAt = new Date().toISOString();
    this.schedulePersist();
    return {
      id: key.id,
      prefix: key.prefix,
      createdAt: key.createdAt,
      revokedAt: key.revokedAt,
    };
  }

  // ---------------- Core Atomic Payment Flow ----------------
  private appendHistory(entry: Omit<StatusHistoryEntry, 'id' | 'at'> & { at?: string }): void {
    this.history.push({
      id: `hst_${crypto.randomBytes(5).toString('hex')}`,
      at: entry.at ?? new Date().toISOString(),
      ...entry,
    });
  }

  /**
   * Conditional update matching:
   * UPDATE payments SET status = toStatus WHERE id = ? AND status = expectedFrom
   * Appends history row in the exact same synchronous step.
   */
  private conditionalTransition(
    payment: Payment,
    expectedFrom: PaymentStatus,
    event: 'SENT_TO_BANK' | 'BANK_APPROVED' | 'BANK_DECLINED' | 'BANK_TIMED_OUT',
    meta: {
      source: StatusHistoryEntry['source'];
      title: string;
      detail: string;
      badgeNote?: string;
      debitRef?: string;
      nextCheckAt?: string | null;
      incrementCheck?: boolean;
    },
  ): boolean {
    if (payment.status !== expectedFrom) {
      return false;
    }
    const nextStatus = transition(expectedFrom, event);
    if (!nextStatus) {
      return false;
    }
    const prev = payment.status;
    payment.status = nextStatus;
    payment.updatedAt = new Date().toISOString();
    if (meta.debitRef && !payment.debitRef) {
      payment.debitRef = meta.debitRef;
    }
    if (meta.incrementCheck) {
      payment.checkCount += 1;
    }
    if (meta.nextCheckAt !== undefined) {
      payment.nextCheckAt = meta.nextCheckAt;
    } else if (nextStatus === 'SUCCEEDED' || nextStatus === 'FAILED') {
      payment.nextCheckAt = null;
    }
    if (nextStatus === 'FAILED') {
      // Release partial unique index so a future explicit retry under a new key can proceed
      const currentLive = this.liveOrderIndex.get(this.orderKey(payment.merchantId, payment.orderId));
      if (currentLive === payment.id) {
        this.liveOrderIndex.delete(this.orderKey(payment.merchantId, payment.orderId));
      }
    }
    this.appendHistory({
      paymentId: payment.id,
      fromStatus: prev,
      toStatus: nextStatus,
      event,
      source: meta.source,
      title: meta.title,
      detail: meta.detail,
      badgeNote: meta.badgeNote,
    });
    this.schedulePersist();
    return true;
  }

  /**
   * Single unified code path for bank HTTP responses, webhooks, and retry worker.
   */
  applyBankResult(input: {
    paymentId: string;
    outcome: BankOutcome;
    source: StatusHistoryEntry['source'];
    debitRef?: string;
    eventId?: string;
    rawPayload?: string;
  }): 'APPLIED' | 'DUPLICATE' | 'CONTRADICTION' {
    const payment = this.payments.get(input.paymentId);
    if (!payment) return 'DUPLICATE';

    const decision = decide(payment.status, input.outcome);

    if (decision === 'IGNORE') {
      if (input.source === 'webhook' && input.outcome !== 'PROCESSING' && input.outcome !== 'NOT_FOUND') {
        this.appendHistory({
          paymentId: payment.id,
          fromStatus: payment.status,
          toStatus: payment.status,
          event: 'DUPLICATE_IGNORED',
          source: input.source,
          title: 'Duplicate bank result ignored',
          detail: `Received ${input.outcome}${input.eventId ? ` (${input.eventId})` : ''} while already ${payment.status}. Status unchanged.`,
        });
        this.schedulePersist();
      }
      return 'DUPLICATE';
    }

    if (decision === 'FLAG_FOR_REVIEW') {
      const reason =
        payment.status === 'SUCCEEDED' && input.outcome === 'DECLINED'
          ? 'Bank said approved, then declined'
          : payment.status === 'FAILED' && input.outcome === 'APPROVED'
            ? 'Bank said declined, then approved'
            : `Unexpected bank result (${input.outcome}) while payment was ${payment.status}`;

      payment.needsReview = true;
      payment.reviewReason = reason;
      payment.updatedAt = new Date().toISOString();

      if (!this.contradictions.has(payment.id)) {
        this.contradictions.set(payment.id, {
          paymentId: payment.id,
          firstLabel: 'First bank message',
          firstTone: payment.status === 'SUCCEEDED' ? 'success' : payment.status === 'FAILED' ? 'error' : 'neutral',
          firstAt: payment.createdAt,
          firstPayload: JSON.stringify({
            outcome: payment.status === 'SUCCEEDED' ? 'APPROVED' : payment.status === 'FAILED' ? 'DECLINED' : payment.status,
            debitRef: payment.debitRef ?? 'pending',
          }),
          secondLabel: input.source === 'webhook' ? 'Second bank message (webhook)' : 'Second bank message',
          secondTone: input.outcome === 'APPROVED' ? 'success' : 'error',
          secondAt: new Date().toISOString(),
          secondPayload:
            input.rawPayload ??
            JSON.stringify({
              outcome: input.outcome,
              eventId: input.eventId ?? 'n/a',
            }),
        });
      }

      this.appendHistory({
        paymentId: payment.id,
        fromStatus: payment.status,
        toStatus: payment.status,
        event: 'CONTRADICTION_FLAGGED',
        source: input.source,
        title: 'Flagged for review',
        detail: `${reason}${input.eventId ? ` (event ${input.eventId})` : ''}. Existing status ${payment.status} preserved.`,
      });
      this.schedulePersist();
      return 'CONTRADICTION';
    }

    // decision === 'APPLY' on PENDING
    if (input.outcome === 'APPROVED') {
      const ok = this.conditionalTransition(payment, 'PENDING', 'BANK_APPROVED', {
        source: input.source,
        title: 'Succeeded',
        detail:
          input.source === 'retry_worker'
            ? 'Retry worker confirmed bank debit; conditional update applied (1 debit).'
            : 'Conditional update applied; 1 bank debit confirmed.',
        debitRef: input.debitRef,
        nextCheckAt: null,
        incrementCheck: input.source === 'retry_worker',
      });
      return ok ? 'APPLIED' : 'DUPLICATE';
    }

    if (input.outcome === 'DECLINED') {
      const ok = this.conditionalTransition(payment, 'PENDING', 'BANK_DECLINED', {
        source: input.source,
        title: 'Failed',
        detail: 'Bank explicitly declined the payment. No money was taken.',
        debitRef: input.debitRef,
        nextCheckAt: null,
        incrementCheck: input.source === 'retry_worker',
      });
      return ok ? 'APPLIED' : 'DUPLICATE';
    }

    // PROCESSING or NOT_FOUND -> stays PENDING, schedule next check with ±20% jitter
    const nextCheckCount = payment.checkCount + (input.source === 'retry_worker' ? 1 : 0);
    const jitter = (Math.random() * 2 - 1) * 0.2;
    const schedule = computeRetrySchedule(this.bank.config.timingProfile, nextCheckCount, jitter);
    const nextCheckAt = new Date(Date.now() + schedule.delayMs).toISOString();
    const transitioned = this.conditionalTransition(payment, 'PENDING', 'BANK_TIMED_OUT', {
      source: input.source,
      title: input.outcome === 'NOT_FOUND' ? 'Not found at bank — scheduled resend' : `Status check ${Math.max(1, nextCheckCount)}: still processing`,
      detail:
        input.outcome === 'NOT_FOUND'
          ? 'Bank had no record for this reference. Resending with the exact same reference.'
          : 'Retry worker checked bank status; next check scheduled.',
      badgeNote: 'A timeout is not a failure',
      nextCheckAt,
      incrementCheck: input.source === 'retry_worker',
    });
    if (transitioned && schedule.shouldFlagForReview && !payment.needsReview) {
      payment.needsReview = true;
      payment.reviewReason = `Still pending after ${payment.checkCount} status checks`;
      this.appendHistory({
        paymentId: payment.id,
        fromStatus: payment.status,
        toStatus: payment.status,
        event: 'MAX_CHECKS_FLAGGED',
        source: 'retry_worker',
        title: 'Flagged for manual review',
        detail: `Reached ${payment.checkCount} checks under ${this.bank.config.timingProfile} profile. Never marked Failed.`,
      });
    }
    this.schedulePersist();
    return transitioned ? 'APPLIED' : 'DUPLICATE';
  }

  async createPayment(input: {
    merchantId: string;
    idempotencyKey: string | undefined;
    amountPaise: unknown;
    currency?: unknown;
    orderId: unknown;
    payerVpa: unknown;
    note?: string;
    fastProofMode?: boolean;
    suppressAutoWebhook?: boolean;
    /** Internal test-only crash fault injection for PRD T10 recovery tests. Never exposed over HTTP. */
    simulateCrash?: 'AFTER_CREATED' | 'AFTER_PENDING_BEFORE_BANK' | 'AFTER_BANK_BEFORE_SAVE';
  }): Promise<CreatePaymentResult> {
    if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) {
      return {
        httpStatus: 400,
        replayed: false,
        body: {
          type: 'https://paylite.test/errors/missing-idempotency-key',
          title: 'Missing Idempotency-Key header',
          status: 400,
          detail: 'Every POST /payments request must include an Idempotency-Key header.',
        },
      };
    }

    const amountCheck = validateAmountPaise(input.amountPaise);
    if (!amountCheck.ok) {
      return {
        httpStatus: 400,
        replayed: false,
        body: {
          type: 'https://paylite.test/errors/invalid-amount',
          title: 'Invalid payment amount',
          status: 400,
          detail: amountCheck.error,
        },
      };
    }

    const currency = typeof input.currency === 'string' ? input.currency.toUpperCase() : 'INR';
    if (currency !== 'INR') {
      return {
        httpStatus: 400,
        replayed: false,
        body: {
          type: 'https://paylite.test/errors/unsupported-currency',
          title: 'Unsupported currency',
          status: 400,
          detail: 'PayLite v1 supports INR only.',
        },
      };
    }

    const orderId = typeof input.orderId === 'string' ? input.orderId.trim() : '';
    if (!isValidOrderId(orderId)) {
      return {
        httpStatus: 400,
        replayed: false,
        body: {
          type: 'https://paylite.test/errors/invalid-order-id',
          title: 'Invalid orderId',
          status: 400,
          detail: 'orderId must be 3–64 characters using letters, numbers, hyphens, or underscores.',
        },
      };
    }

    const payerVpa = typeof input.payerVpa === 'string' ? input.payerVpa.trim().toLowerCase() : '';
    if (!isValidPayerVpa(payerVpa)) {
      return {
        httpStatus: 400,
        replayed: false,
        body: {
          type: 'https://paylite.test/errors/invalid-payer-vpa',
          title: 'Invalid payerVpa',
          status: 400,
          detail: 'Enter a valid payer ID like success@paylite.',
        },
      };
    }

    const idempotencyKey = input.idempotencyKey.trim();
    const requestHash = computeRequestHash({
      amountPaise: amountCheck.paise,
      currency,
      orderId,
      payerVpa,
    });

    // ---- ATOMIC SYNCHRONOUS SECTION (zero awaits: mimics UNIQUE ON CONFLICT DO NOTHING) ----
    const ik = this.idemKey(input.merchantId, idempotencyKey);
    const existingId = this.idempotencyIndex.get(ik);
    if (existingId) {
      const existing = this.payments.get(existingId)!;
      if (existing.requestHash !== requestHash) {
        return {
          httpStatus: 422,
          replayed: false,
          body: {
            type: 'https://paylite.test/errors/idempotency-mismatch',
            title: 'Idempotency key reused with different request',
            status: 422,
            detail: 'This Idempotency-Key was already used with different payment parameters.',
          },
        };
      }
      return {
        httpStatus: 200,
        replayed: true,
        body: { ...existing },
      };
    }

    // Rule 3: Partial unique index on (merchantId, orderId) WHERE status !== 'FAILED'
    const ok = this.orderKey(input.merchantId, orderId);
    const livePaymentId = this.liveOrderIndex.get(ok);
    if (livePaymentId) {
      const livePayment = this.payments.get(livePaymentId)!;
      return {
        httpStatus: 409,
        replayed: false,
        body: {
          type: 'https://paylite.test/errors/order-already-live',
          title: 'Order already has a live payment',
          status: 409,
          detail: `Order ${orderId} already has payment ${livePayment.id} in status ${livePayment.status}.`,
          existingPaymentId: livePayment.id,
        },
      };
    }

    // Insert as CREATED and reserve both unique indexes synchronously
    const nowIso = new Date().toISOString();
    const paymentId = `pay_${crypto.randomBytes(6).toString('hex')}`;
    const payment: Payment = {
      id: paymentId,
      merchantId: input.merchantId,
      idempotencyKey,
      requestHash,
      orderId,
      amountPaise: amountCheck.paise,
      currency: 'INR',
      payerVpa,
      note: input.note?.trim() || `Payment for order ${orderId}`,
      status: 'CREATED',
      needsReview: false,
      reviewReason: null,
      checkCount: 0,
      nextCheckAt: null,
      webhookCount: 0,
      verifiedWebhookCount: 0,
      debitRef: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.payments.set(paymentId, payment);
    this.idempotencyIndex.set(ik, paymentId);
    this.liveOrderIndex.set(ok, paymentId);
    this.appendHistory({
      paymentId,
      fromStatus: null,
      toStatus: 'CREATED',
      event: 'CREATED',
      source: 'api',
      title: 'Created',
      detail: `Payment row committed with idempotency key ${idempotencyKey}.`,
    });

    if (input.simulateCrash === 'AFTER_CREATED') {
      // Simulate process crash after committing CREATED row, before moving to PENDING
      payment.createdAt = new Date(Date.now() - 35_000).toISOString();
      throw new Error('SIMULATED_CRASH_AFTER_CREATED');
    }

    // Rule 4: Commit PENDING before calling the bank!
    const movedToPending = this.conditionalTransition(payment, 'CREATED', 'SENT_TO_BANK', {
      source: 'api',
      title: 'Pending, sent to bank',
      detail: `Committed Pending before calling bank with reference ${paymentId}.`,
      nextCheckAt: new Date(Date.now() + (input.fastProofMode ? 400 : 2500)).toISOString(),
    });
    this.schedulePersist();
    // ---- END ATOMIC SYNCHRONOUS SECTION ----

    if (input.simulateCrash === 'AFTER_PENDING_BEFORE_BANK') {
      payment.nextCheckAt = new Date(Date.now() - 1_000).toISOString();
      throw new Error('SIMULATED_CRASH_AFTER_PENDING_BEFORE_BANK');
    }

    if (movedToPending) {
      const bankResp = await this.bank.debit({
        reference: paymentId,
        amountPaise: payment.amountPaise,
        payerVpa,
        merchantId: input.merchantId,
        fastProofMode: input.fastProofMode,
        suppressAutoWebhook: input.suppressAutoWebhook,
      });

      if (input.simulateCrash === 'AFTER_BANK_BEFORE_SAVE') {
        payment.nextCheckAt = new Date(Date.now() - 1_000).toISOString();
        throw new Error('SIMULATED_CRASH_AFTER_BANK_BEFORE_SAVE');
      }

      if (bankResp.status === 'APPROVED') {
        this.applyBankResult({
          paymentId,
          outcome: 'APPROVED',
          source: 'bank_response',
          debitRef: bankResp.debitRef,
        });
      } else if (bankResp.status === 'DECLINED') {
        this.applyBankResult({
          paymentId,
          outcome: 'DECLINED',
          source: 'bank_response',
          debitRef: bankResp.debitRef,
        });
      } else {
        // TIMED_OUT or LOST: NEVER mark as Failed!
        const jitter = (Math.random() * 2 - 1) * 0.2;
        const nextDelay = input.fastProofMode
          ? 250
          : this.bank.config.timingProfile === 'upi'
            ? computeRetrySchedule('upi', 0, jitter).delayMs
            : payerVpa === 'silent@paylite' || payerVpa === 'lost@paylite'
              ? 2500
              : 4000;
        this.conditionalTransition(payment, 'PENDING', 'BANK_TIMED_OUT', {
          source: 'bank_response',
          title: bankResp.status === 'LOST' ? 'Request lost before bank' : 'Bank timed out',
          detail:
            bankResp.status === 'LOST'
              ? 'First request dropped before reaching bank. Retry worker will resend with the same reference.'
              : 'Bank did not respond before timeout. Retry worker scheduled.',
          badgeNote: 'A timeout is not a failure',
          nextCheckAt: new Date(Date.now() + nextDelay).toISOString(),
        });
      }
    }

    return {
      httpStatus: 201,
      replayed: false,
      body: { ...payment },
    };
  }

  receiveWebhook(input: {
    rawBody: string;
    timestampHeader: string;
    signatureHeader: string;
  }): { httpStatus: number; body: Record<string, unknown> } {
    const verification = verifyWebhookSignature(
      input.rawBody,
      input.timestampHeader,
      input.signatureHeader,
      this.webhookSecret,
    );

    if (!verification.ok) {
      const rejectId = `evt_rej_${crypto.randomBytes(4).toString('hex')}`;
      const log: WebhookEventLog = {
        eventId: rejectId,
        merchantId: DEMO_MERCHANT_ID,
        paymentId: null,
        outcome: null,
        amountPaise: null,
        signatureStatus: 'REJECTED',
        disposition: verification.reason,
        timestampHeader: input.timestampHeader,
        rawPayload: input.rawBody,
        receivedAt: new Date().toISOString(),
      };
      this.webhookEvents.set(rejectId, log);
      this.webhookOrder.push(rejectId);
      this.schedulePersist();
      return {
        httpStatus: 401,
        body: {
          title: 'Webhook signature rejected',
          status: 401,
          reason: verification.reason,
        },
      };
    }

    let parsed: {
      eventId?: string;
      reference?: string;
      outcome?: BankOutcome;
      amountPaise?: number;
      debitRef?: string;
      merchantId?: string;
    };
    try {
      parsed = JSON.parse(input.rawBody);
    } catch {
      return { httpStatus: 400, body: { title: 'Malformed JSON webhook body', status: 400 } };
    }

    const ALLOWED_OUTCOMES = new Set<BankOutcome>(['APPROVED', 'DECLINED', 'PROCESSING', 'NOT_FOUND']);
    if (!parsed.outcome || !ALLOWED_OUTCOMES.has(parsed.outcome)) {
      return { httpStatus: 400, body: { title: 'Invalid webhook outcome', status: 400 } };
    }

    const eventId = parsed.eventId || `evt_${crypto.randomBytes(4).toString('hex')}`;
    const payment = parsed.reference ? this.payments.get(parsed.reference) : undefined;

    if (payment && parsed.merchantId && parsed.merchantId !== payment.merchantId) {
      const log: WebhookEventLog = {
        eventId,
        merchantId: parsed.merchantId,
        paymentId: parsed.reference ?? null,
        outcome: parsed.outcome,
        amountPaise: typeof parsed.amountPaise === 'number' ? parsed.amountPaise : null,
        signatureStatus: 'VERIFIED',
        disposition: 'UNKNOWN_PAYMENT',
        timestampHeader: input.timestampHeader,
        rawPayload: input.rawBody,
        receivedAt: new Date().toISOString(),
      };
      this.webhookEvents.set(eventId, log);
      this.webhookOrder.push(eventId);
      this.schedulePersist();
      return { httpStatus: 200, body: { eventId, disposition: 'UNKNOWN_PAYMENT' } };
    }

    if (payment) {
      payment.webhookCount += 1;
    }

    // Deduplicate strictly by eventId
    if (this.webhookEvents.has(eventId)) {
      if (payment) {
        this.appendHistory({
          paymentId: payment.id,
          fromStatus: payment.status,
          toStatus: payment.status,
          event: 'WEBHOOK_DUPLICATE',
          source: 'webhook',
          title: 'Duplicate webhook ignored',
          detail: `Event ${eventId} already processed. No status change applied.`,
        });
      }
      this.schedulePersist();
      return { httpStatus: 200, body: { eventId, disposition: 'DUPLICATE' } };
    }

    if (!payment) {
      const log: WebhookEventLog = {
        eventId,
        merchantId: parsed.merchantId ?? DEMO_MERCHANT_ID,
        paymentId: parsed.reference ?? null,
        outcome: parsed.outcome,
        amountPaise: typeof parsed.amountPaise === 'number' ? parsed.amountPaise : null,
        signatureStatus: 'VERIFIED',
        disposition: 'UNKNOWN_PAYMENT',
        timestampHeader: input.timestampHeader,
        rawPayload: input.rawBody,
        receivedAt: new Date().toISOString(),
      };
      this.webhookEvents.set(eventId, log);
      this.webhookOrder.push(eventId);
      this.schedulePersist();
      return { httpStatus: 200, body: { eventId, disposition: 'UNKNOWN_PAYMENT' } };
    }

    payment.verifiedWebhookCount += 1;

    // Verify amount is strictly present as integer paise and matches stored payment
    if (typeof parsed.amountPaise !== 'number' || !Number.isInteger(parsed.amountPaise) || parsed.amountPaise !== payment.amountPaise) {
      payment.needsReview = true;
      payment.reviewReason = `Webhook amount mismatch: expected ${payment.amountPaise} paise, received ${String(parsed.amountPaise)}`;
      const log: WebhookEventLog = {
        eventId,
        merchantId: payment.merchantId,
        paymentId: payment.id,
        outcome: parsed.outcome,
        amountPaise: typeof parsed.amountPaise === 'number' ? parsed.amountPaise : null,
        signatureStatus: 'VERIFIED',
        disposition: 'AMOUNT_MISMATCH',
        timestampHeader: input.timestampHeader,
        rawPayload: input.rawBody,
        receivedAt: new Date().toISOString(),
      };
      this.webhookEvents.set(eventId, log);
      this.webhookOrder.push(eventId);
      this.appendHistory({
        paymentId: payment.id,
        fromStatus: payment.status,
        toStatus: payment.status,
        event: 'AMOUNT_MISMATCH',
        source: 'webhook',
        title: 'Webhook amount mismatch',
        detail: payment.reviewReason,
      });
      this.schedulePersist();
      return { httpStatus: 200, body: { eventId, disposition: 'AMOUNT_MISMATCH' } };
    }

    this.appendHistory({
      paymentId: payment.id,
      fromStatus: payment.status,
      toStatus: payment.status,
      event: 'WEBHOOK_VERIFIED',
      source: 'webhook',
      title: 'Webhook received, signature verified',
      detail: `HMAC-SHA256 verified over raw body. Event ${eventId} recorded.`,
    });

    const disposition = this.applyBankResult({
      paymentId: payment.id,
      outcome: parsed.outcome,
      source: 'webhook',
      debitRef: parsed.debitRef,
      eventId,
      rawPayload: input.rawBody,
    });

    const log: WebhookEventLog = {
      eventId,
      merchantId: payment.merchantId,
      paymentId: payment.id,
      outcome: parsed.outcome,
      amountPaise: parsed.amountPaise,
      signatureStatus: 'VERIFIED',
      disposition,
      timestampHeader: input.timestampHeader,
      rawPayload: input.rawBody,
      receivedAt: new Date().toISOString(),
    };
    this.webhookEvents.set(eventId, log);
    this.webhookOrder.push(eventId);
    this.schedulePersist();

    return { httpStatus: 200, body: { eventId, disposition } };
  }

  // ---------------- Retry Worker ----------------
  async runRetryWorkerTick(): Promise<number> {
    const nowMs = Date.now();
    const due: Payment[] = [];

    for (const p of this.payments.values()) {
      if (p.status === 'PENDING' && p.nextCheckAt && Date.parse(p.nextCheckAt) <= nowMs) {
        // Push nextCheckAt forward immediately (FOR UPDATE SKIP LOCKED semantic)
        p.nextCheckAt = new Date(nowMs + 15_000).toISOString();
        due.push(p);
      } else if (p.status === 'CREATED' && nowMs - Date.parse(p.createdAt) > 30_000) {
        // Claim CREATED -> PENDING synchronously before any await so overlapping ticks cannot double-claim
        const claimed = this.conditionalTransition(p, 'CREATED', 'SENT_TO_BANK', {
          source: 'retry_worker',
          title: 'Worker claimed unsent payment',
          detail: 'Recovered stale CREATED payment and moved to Pending before calling bank.',
          nextCheckAt: new Date(nowMs + 15_000).toISOString(),
        });
        if (claimed) {
          due.push(p);
        }
      }
    }

    for (const payment of due) {
      try {
        await this.checkSinglePaymentWithBank(payment);
      } catch {
        // Never abort remaining due payments on a transient bank failure; nextCheckAt is already pushed forward
      }
    }
    return due.length;
  }

  async checkSinglePaymentWithBank(payment: Payment): Promise<void> {
    if (payment.status === 'CREATED') {
      this.conditionalTransition(payment, 'CREATED', 'SENT_TO_BANK', {
        source: 'retry_worker',
        title: 'Worker claimed unsent payment',
        detail: `Recovered stale CREATED payment and moved to Pending before calling bank.`,
        nextCheckAt: new Date(Date.now() + 2000).toISOString(),
      });
    }
    if (payment.status !== 'PENDING') return;

    const statusResp = await this.bank.checkStatus(payment.id);
    if (statusResp.outcome === 'NOT_FOUND') {
      // Safe resend because mock bank deduplicates by reference
      const resendResp = await this.bank.debit({
        reference: payment.id,
        amountPaise: payment.amountPaise,
        payerVpa: payment.payerVpa,
        merchantId: payment.merchantId,
        fastProofMode: true,
      });
      if (resendResp.status === 'APPROVED') {
        this.applyBankResult({
          paymentId: payment.id,
          outcome: 'APPROVED',
          source: 'retry_worker',
          debitRef: resendResp.debitRef,
        });
      } else if (resendResp.status === 'DECLINED') {
        this.applyBankResult({
          paymentId: payment.id,
          outcome: 'DECLINED',
          source: 'retry_worker',
          debitRef: resendResp.debitRef,
        });
      } else {
        this.applyBankResult({
          paymentId: payment.id,
          outcome: 'NOT_FOUND',
          source: 'retry_worker',
        });
      }
      return;
    }

    if (statusResp.outcome === 'APPROVED' || statusResp.outcome === 'DECLINED') {
      this.applyBankResult({
        paymentId: payment.id,
        outcome: statusResp.outcome,
        source: 'retry_worker',
        debitRef: statusResp.debitRef,
      });
      return;
    }

    this.applyBankResult({
      paymentId: payment.id,
      outcome: 'PROCESSING',
      source: 'retry_worker',
    });
  }

  async manualStatusCheck(merchantId: string, paymentId: string): Promise<PaymentDetailResponse | null> {
    const payment = this.payments.get(paymentId);
    if (!payment || payment.merchantId !== merchantId) return null;
    await this.checkSinglePaymentWithBank(payment);
    return this.getPaymentDetail(merchantId, paymentId);
  }

  // ---------------- Queries (Strict Merchant Isolation) ----------------
  listPayments(
    merchantId: string,
    opts?: { status?: string; search?: string; range?: string },
  ): Payment[] {
    const q = opts?.search?.trim().toLowerCase() ?? '';
    const statusFilter = opts?.status?.toUpperCase() ?? 'ALL';
    const range = opts?.range ?? 'all';
    const nowMs = Date.now();

    return Array.from(this.payments.values())
      .filter((p) => p.merchantId === merchantId)
      .filter((p) => {
        if (statusFilter === 'NEEDS_REVIEW' || statusFilter === 'NEEDS REVIEW') {
          return p.needsReview;
        }
        if (statusFilter && statusFilter !== 'ALL') {
          return p.status === statusFilter;
        }
        return true;
      })
      .filter((p) => {
        if (!q) return true;
        return (
          p.orderId.toLowerCase().includes(q) ||
          p.id.toLowerCase().includes(q) ||
          p.payerVpa.toLowerCase().includes(q)
        );
      })
      .filter((p) => {
        const ageMs = nowMs - Date.parse(p.createdAt);
        if (range === 'today') return ageMs <= 24 * 60 * 60 * 1000;
        if (range === '7d') return ageMs <= 7 * 24 * 60 * 60 * 1000;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getReconciliationRows(
    merchantId: string,
    opts?: { status?: string; search?: string; range?: string },
  ): ReconciliationRow[] {
    const payments = this.listPayments(merchantId, opts);
    const requestCounts = new Map<string, number>();
    for (const entry of this.bank.requestLog) {
      requestCounts.set(entry.reference, (requestCounts.get(entry.reference) ?? 0) + 1);
    }
    return payments.map((p) => {
      const bankDebit = this.bank.debits.get(p.id);
      const debitsCount = bankDebit && bankDebit.outcome === 'APPROVED' ? 1 : p.debitRef && p.status === 'SUCCEEDED' ? 1 : 0;
      const loggedCalls = requestCounts.get(p.id) ?? 0;
      return {
        paymentId: p.id,
        orderId: p.orderId,
        idempotencyKey: p.idempotencyKey,
        amountPaise: p.amountPaise,
        currency: p.currency,
        payerVpa: p.payerVpa,
        status: p.status,
        needsReview: p.needsReview,
        reviewReason: p.reviewReason,
        debitRef: p.debitRef,
        bankRequests: loggedCalls > 0 ? loggedCalls : p.status === 'CREATED' ? 0 : 1,
        debitsCount,
        checkCount: p.checkCount,
        webhookCount: p.webhookCount,
        verifiedWebhookCount: p.verifiedWebhookCount,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      };
    });
  }

  getPaymentDetail(merchantId: string, paymentId: string): PaymentDetailResponse | null {
    const payment = this.payments.get(paymentId);
    if (!payment || payment.merchantId !== merchantId) return null;
    const history = this.history
      .filter((h) => h.paymentId === paymentId)
      .sort((a, b) => a.at.localeCompare(b.at));
    const webhooks = this.webhookOrder
      .map((id) => this.webhookEvents.get(id))
      .filter((w): w is WebhookEventLog => Boolean(w && w.paymentId === paymentId && w.merchantId === merchantId))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    return { payment, history, webhooks };
  }

  getOverviewMetrics(merchantId: string): OverviewMetrics {
    const merchantPayments = this.listPayments(merchantId);
    const nowMs = Date.now();
    const todayPayments = merchantPayments.filter((p) => nowMs - Date.parse(p.createdAt) <= 24 * 60 * 60 * 1000);
    const succeededToday = todayPayments.filter((p) => p.status === 'SUCCEEDED');
    const collectedTodayPaise = succeededToday.reduce((sum, p) => sum + p.amountPaise, 0);
    const terminalCount = merchantPayments.filter((p) => p.status === 'SUCCEEDED' || p.status === 'FAILED').length;
    const succeededCount = merchantPayments.filter((p) => p.status === 'SUCCEEDED').length;
    const successRatePct = terminalCount === 0 ? 100 : Math.round((succeededCount / terminalCount) * 1000) / 10;
    const pendingPayments = merchantPayments.filter((p) => p.status === 'PENDING');
    const pendingOverFive = pendingPayments.filter((p) => nowMs - Date.parse(p.createdAt) >= 5 * 60 * 1000);
    const needsReview = merchantPayments.filter((p) => p.needsReview);

    // Group into 6 hourly buckets across recent window for bar chart
    const buckets: HourlyBucket[] = [];
    for (let i = 5; i >= 0; i--) {
      const startMs = nowMs - (i + 1) * 2 * 60 * 60 * 1000;
      const endMs = nowMs - i * 2 * 60 * 60 * 1000;
      const labelDate = new Date(endMs);
      const hourLabel = labelDate.toLocaleTimeString('en-IN', { hour: 'numeric', hour12: true });
      const inBucket = merchantPayments.filter((p) => {
        const t = Date.parse(p.createdAt);
        return t > startMs && t <= endMs;
      });
      buckets.push({
        hourLabel,
        succeeded: inBucket.filter((p) => p.status === 'SUCCEEDED').length,
        pending: inBucket.filter((p) => p.status === 'PENDING').length,
        failed: inBucket.filter((p) => p.status === 'FAILED').length,
      });
    }

    const attentionCases: OverviewMetrics['attentionCases'] = [
      ...needsReview.map((p) => ({
        id: `att_rev_${p.id}`,
        kind: 'contradiction' as const,
        orderId: p.orderId,
        paymentId: p.id,
        amountPaise: p.amountPaise,
        title: p.reviewReason || 'Contradictory bank result',
        subtitle: `Order ${p.orderId} kept ${p.status} pending review`,
      })),
      ...pendingOverFive.map((p) => ({
        id: `att_pnd_${p.id}`,
        kind: 'pending_long' as const,
        orderId: p.orderId,
        paymentId: p.id,
        amountPaise: p.amountPaise,
        title: 'Pending over 5 minutes',
        subtitle: `Order ${p.orderId} · ${p.checkCount} status checks completed`,
      })),
    ];

    return {
      collectedTodayPaise,
      succeededTodayCount: succeededToday.length,
      successRatePct,
      pendingCount: pendingPayments.length,
      pendingOverFiveMinCount: pendingOverFive.length,
      needsReviewCount: needsReview.length,
      totalPayments: merchantPayments.length,
      hourly: buckets,
      dailyTrend: computeDailyTrends(merchantPayments, 7, nowMs),
      recentPayments: merchantPayments.slice(0, 6),
      attentionCases,
    };
  }

  listWebhookLogs(merchantId: string): WebhookEventLog[] {
    return this.webhookOrder
      .map((id) => this.webhookEvents.get(id))
      .filter((w): w is WebhookEventLog => Boolean(w && w.merchantId === merchantId))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  }

  // ---------------- Review Queue ----------------
  listReviewCases(merchantId: string): ReviewCase[] {
    return Array.from(this.payments.values())
      .filter((p) => p.merchantId === merchantId && p.needsReview)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((payment) => {
        const pair = this.contradictions.get(payment.id);
        return {
          payment,
          firstMessage: pair
            ? {
                label: pair.firstLabel,
                tone: pair.firstTone,
                at: pair.firstAt,
                payload: pair.firstPayload,
              }
            : {
                label: 'Recorded payment state',
                tone: payment.status === 'SUCCEEDED' ? 'success' : 'neutral',
                at: payment.createdAt,
                payload: JSON.stringify({ status: payment.status, debitRef: payment.debitRef }),
              },
          secondMessage: pair
            ? {
                label: pair.secondLabel,
                tone: pair.secondTone,
                at: pair.secondAt,
                payload: pair.secondPayload,
              }
            : {
                label: 'Flagged condition',
                tone: 'error',
                at: payment.updatedAt,
                payload: JSON.stringify({ reason: payment.reviewReason }),
              },
          actions: this.reviewActions.filter((a) => a.paymentId === payment.id),
        };
      });
  }

  listResolvedReviewActions(merchantId: string): Array<ReviewAction & { orderId: string; status: PaymentStatus }> {
    return this.reviewActions
      .map((action) => {
        const p = this.payments.get(action.paymentId);
        if (!p || p.merchantId !== merchantId) return null;
        return { ...action, orderId: p.orderId, status: p.status };
      })
      .filter((x): x is ReviewAction & { orderId: string; status: PaymentStatus } => Boolean(x))
      .sort((a, b) => b.at.localeCompare(a.at));
  }

  closeReviewCase(merchantId: string, paymentId: string, note: string, actor: string): Payment | null {
    const payment = this.payments.get(paymentId);
    if (!payment || payment.merchantId !== merchantId) return null;
    if (!payment.needsReview) return payment;

    const cleanNote = note.trim();
    if (!cleanNote) return null;

    payment.needsReview = false;
    payment.updatedAt = new Date().toISOString();
    this.reviewActions.push({
      id: `rev_${crypto.randomBytes(5).toString('hex')}`,
      paymentId,
      note: cleanNote,
      actor,
      at: new Date().toISOString(),
    });
    this.appendHistory({
      paymentId,
      fromStatus: payment.status,
      toStatus: payment.status,
      event: 'REVIEW_CLOSED',
      source: 'system',
      title: 'Review case closed',
      detail: `${actor}: ${cleanNote}. Payment status remained ${payment.status}.`,
    });
    this.schedulePersist();
    return payment;
  }

  // ---------------- Payment Links & Hosted Checkout ----------------
  private computeLinkState(link: StoredPaymentLink): PaymentLinkState {
    if (link.latestPaymentId) {
      const p = this.payments.get(link.latestPaymentId);
      if (p?.status === 'SUCCEEDED') return 'PAID';
      if (p?.status === 'PENDING' || p?.status === 'CREATED') return 'PAYMENT_IN_PROGRESS';
    }
    if (Date.parse(link.expiresAt) <= Date.now()) {
      return 'EXPIRED';
    }
    return 'UNPAID';
  }

  private toPublicLink(link: StoredPaymentLink, origin = 'https://paylite.test'): PaymentLink {
    return {
      ...link,
      state: this.computeLinkState(link),
      url: `${origin}/checkout/${link.token}`,
    };
  }

  listPaymentLinks(merchantId: string, origin?: string): PaymentLink[] {
    return Array.from(this.paymentLinks.values())
      .filter((l) => l.merchantId === merchantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((l) => this.toPublicLink(l, origin));
  }

  createPaymentLink(
    merchantId: string,
    input: { orderId: string; amountPaise: unknown; expiresHours: number; note?: string },
    origin?: string,
  ): { ok: true; link: PaymentLink } | { ok: false; status: number; error: string } {
    const orderId = input.orderId.trim();
    if (!isValidOrderId(orderId)) {
      return { ok: false, status: 400, error: 'Order ID must be 3–64 letters, numbers, hyphens, or underscores.' };
    }
    const amountCheck = validateAmountPaise(input.amountPaise);
    if (!amountCheck.ok) {
      return { ok: false, status: 400, error: amountCheck.error };
    }
    const okKey = this.orderKey(merchantId, orderId);
    if (this.linkOrderIndex.has(okKey)) {
      return { ok: false, status: 409, error: 'This order already has a link' };
    }
    const hours = Math.max(1, Math.min(168, Math.round(input.expiresHours || 24)));
    const token = `lnk_${crypto.randomBytes(6).toString('hex')}`;
    const record: StoredPaymentLink = {
      token,
      merchantId,
      orderId,
      amountPaise: amountCheck.paise,
      note: input.note?.trim() || `Order ${orderId}`,
      expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000).toISOString(),
      attemptNumber: 1,
      latestPaymentId: null,
      createdAt: new Date().toISOString(),
    };
    this.paymentLinks.set(token, record);
    this.linkOrderIndex.set(okKey, token);
    this.schedulePersist();
    return { ok: true, link: this.toPublicLink(record, origin) };
  }

  getCheckoutView(token: string): CheckoutView | null {
    const link = this.paymentLinks.get(token);
    if (!link) return null;
    const merchant = this.merchants.get(link.merchantId);
    const expired = Date.parse(link.expiresAt) <= Date.now();
    const payment = link.latestPaymentId ? this.payments.get(link.latestPaymentId) ?? null : null;

    let state: CheckoutView['state'] = 'READY';
    if (payment) {
      if (payment.status === 'SUCCEEDED') state = 'SUCCEEDED';
      else if (payment.status === 'PENDING' || payment.status === 'CREATED') state = 'PENDING';
      else if (payment.status === 'FAILED') state = 'FAILED';
    } else if (expired) {
      state = 'EXPIRED';
    }

    return {
      token: link.token,
      merchantName: merchant?.name ?? 'PayLite Merchant',
      accentColor: this.getCheckoutTheme(link.merchantId).accentColor,
      orderId: link.orderId,
      amountPaise: link.amountPaise,
      note: link.note,
      expiresAt: link.expiresAt,
      expired,
      attemptNumber: link.attemptNumber,
      state,
      payment: payment
        ? {
            id: payment.id,
            status: payment.status,
            payerVpa: payment.payerVpa,
            createdAt: payment.createdAt,
            updatedAt: payment.updatedAt,
            checkCount: payment.checkCount,
            nextCheckAt: payment.nextCheckAt,
          }
        : null,
    };
  }

  async payCheckoutLink(token: string, payerVpa: string): Promise<{ ok: true; view: CheckoutView; replayed: boolean } | { ok: false; status: number; error: string }> {
    const link = this.paymentLinks.get(token);
    if (!link) {
      return { ok: false, status: 404, error: 'Payment link not found.' };
    }
    const existingPayment = link.latestPaymentId ? this.payments.get(link.latestPaymentId) : null;
    if (!existingPayment && Date.parse(link.expiresAt) <= Date.now()) {
      return { ok: false, status: 410, error: 'This payment link has expired.' };
    }
    if (existingPayment && (existingPayment.status === 'SUCCEEDED' || existingPayment.status === 'PENDING' || existingPayment.status === 'CREATED')) {
      return { ok: true, view: this.getCheckoutView(token)!, replayed: true };
    }

    const vpa = payerVpa.trim().toLowerCase();
    if (!isValidPayerVpa(vpa)) {
      return { ok: false, status: 400, error: 'Enter a valid payer ID such as success@paylite.' };
    }

    // Key is derived server-side from link token + attempt number so double-click/refresh/tab 2 reuse it!
    const derivedKey = deriveCheckoutIdempotencyKey(link.token, link.attemptNumber);
    const result = await this.createPayment({
      merchantId: link.merchantId,
      idempotencyKey: derivedKey,
      amountPaise: link.amountPaise,
      currency: 'INR',
      orderId: link.orderId,
      payerVpa: vpa,
      note: link.note,
    });

    if (result.httpStatus === 201 || result.httpStatus === 200) {
      link.latestPaymentId = String(result.body.id);
      this.schedulePersist();
      return { ok: true, view: this.getCheckoutView(token)!, replayed: result.replayed };
    }

    if (result.httpStatus === 409 && typeof result.body.existingPaymentId === 'string') {
      link.latestPaymentId = result.body.existingPaymentId;
      this.schedulePersist();
      return { ok: true, view: this.getCheckoutView(token)!, replayed: true };
    }

    return {
      ok: false,
      status: result.httpStatus,
      error: String(result.body.detail || result.body.title || 'Could not process payment.'),
    };
  }

  retryDeclinedCheckoutLink(token: string): CheckoutView | null {
    const link = this.paymentLinks.get(token);
    if (!link) return null;
    const payment = link.latestPaymentId ? this.payments.get(link.latestPaymentId) : null;
    // Retry is ONLY allowed after an explicit bank decline!
    if (!payment || payment.status !== 'FAILED') {
      return this.getCheckoutView(token);
    }
    link.attemptNumber += 1;
    link.latestPaymentId = null;
    this.schedulePersist();
    return this.getCheckoutView(token);
  }

  // ---------------- Bank Simulator ----------------
  getSimulatorConfig(): SimulatorConfig {
    return this.bank.getConfig();
  }

  updateSimulatorConfig(partial: Partial<SimulatorConfig>): SimulatorConfig {
    const updated = this.bank.updateConfig(partial);
    this.schedulePersist();
    return updated;
  }

  resetSimulatorConfig(): SimulatorConfig {
    const reset = this.bank.resetConfig();
    this.schedulePersist();
    return reset;
  }

  // ---------------- Server-Side Proof Lab ----------------
  async runProofScenario(scenarioId: ProofScenarioId, loopbackPort: number): Promise<ProofResult> {
    const startMs = Date.now();
    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const orderId = `PRF-${suffix}`;
    const eventLog: ProofResult['eventLog'] = [];
    const logEvent = (label: string, detail: string) => {
      eventLog.push({ at: new Date().toISOString(), label, detail });
    };

    if (scenarioId === 'burst_100') {
      const idemKey = `proof-burst-${suffix}`;
      const baseUrl = `http://127.0.0.1:${loopbackPort}/api/payments`;
      const payload = JSON.stringify({
        amountPaise: 49900,
        currency: 'INR',
        orderId,
        payerVpa: 'success@paylite',
      });

      logEvent('Dispatch burst', 'Firing 100 concurrent HTTP POST /api/payments requests over loopback with identical Idempotency-Key.');

      const responses = await Promise.all(
        Array.from({ length: 100 }, async (_, index): Promise<ProofTile> => {
          const res = await fetch(baseUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-API-Key': this.internalProofApiKey,
              'Idempotency-Key': idemKey,
            },
            body: payload,
          });
          const data = (await res.json()) as { id?: string };
          return {
            index,
            httpStatus: res.status,
            replayed: res.headers.get('idempotent-replayed') === 'true',
            paymentId: data.id ?? null,
          };
        }),
      );

      const createdCount = responses.filter((r) => r.httpStatus === 201).length;
      const replayedCount = responses.filter((r) => r.httpStatus === 200 && r.replayed).length;
      const serverErrors = responses.filter((r) => r.httpStatus >= 500).length;
      const uniquePaymentIds = new Set(responses.map((r) => r.paymentId).filter(Boolean));
      const paymentId = Array.from(uniquePaymentIds)[0] ?? '';
      const debitRequestsToBank = paymentId ? this.bank.countDebitRequestsForReference(paymentId) : 0;
      const debitsTaken = paymentId ? this.bank.countDebitsForReference(paymentId) : 0;
      const payment = this.payments.get(paymentId);

      logEvent('Responses collected', `${createdCount}× 201 Created, ${replayedCount}× 200 Idempotent-Replayed, ${serverErrors} server errors.`);
      logEvent('Bank ledger check', `${debitRequestsToBank} debit request reached mock bank; ${debitsTaken} debit recorded.`);
      logEvent('Database check', `${uniquePaymentIds.size} payment row created (${paymentId}).`);

      const passed =
        uniquePaymentIds.size === 1 &&
        debitRequestsToBank === 1 &&
        debitsTaken === 1 &&
        serverErrors === 0 &&
        createdCount === 1 &&
        replayedCount === 99;

      return {
        scenarioId,
        title: '100 identical requests',
        subtitle: 'Server-side concurrent HTTP burst with one idempotency key.',
        passed,
        ranAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        requestsSent: 100,
        paymentsCreated: uniquePaymentIds.size,
        debitRequestsToBank,
        debitsTaken,
        finalStatus: payment?.status ?? 'CREATED',
        needsReview: payment?.needsReview ?? false,
        paymentId,
        orderId,
        summaryLine: `${createdCount}× 201 Created · ${replayedCount}× 200 Idempotent-Replayed`,
        tiles: responses,
        eventLog,
      };
    }

    if (scenarioId === 'silent_bank') {
      const idemKey = `proof-silent-${suffix}`;
      logEvent('Create payment', `Submitting payment for ${orderId} with silent@paylite.`);
      const res = await this.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: idemKey,
        amountPaise: 85000,
        currency: 'INR',
        orderId,
        payerVpa: 'silent@paylite',
        note: `Proof Lab silent bank test (${orderId})`,
        fastProofMode: true,
      });
      const paymentId = String(res.body.id);
      const payment = this.payments.get(paymentId)!;
      logEvent('Sync bank call timed out', `Payment stayed ${payment.status} (never marked Failed).`);
      await this.checkSinglePaymentWithBank(payment);
      logEvent('Retry worker recovery', `Worker checked bank status and moved payment to ${payment.status}.`);

      const debitRequestsToBank = this.bank.countDebitRequestsForReference(paymentId);
      const debitsTaken = this.bank.countDebitsForReference(paymentId);
      const passed = payment.status === 'SUCCEEDED' && debitRequestsToBank === 1 && debitsTaken === 1;

      return {
        scenarioId,
        title: 'Bank takes money and goes silent',
        subtitle: 'Worker recovers payment status without issuing a second debit.',
        passed,
        ranAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        requestsSent: 1,
        paymentsCreated: 1,
        debitRequestsToBank,
        debitsTaken,
        finalStatus: payment.status,
        needsReview: payment.needsReview,
        paymentId,
        orderId,
        summaryLine: 'Timed out -> Pending -> Retry worker confirmed Succeeded (1 debit)',
        eventLog,
      };
    }

    if (scenarioId === 'lost_request') {
      const idemKey = `proof-lost-${suffix}`;
      logEvent('Create payment', `Submitting payment for ${orderId} with lost@paylite.`);
      const res = await this.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: idemKey,
        amountPaise: 120000,
        currency: 'INR',
        orderId,
        payerVpa: 'lost@paylite',
        note: `Proof Lab lost request test (${orderId})`,
        fastProofMode: true,
      });
      const paymentId = String(res.body.id);
      const payment = this.payments.get(paymentId)!;
      logEvent('First request lost', `Bank never received reference ${paymentId}; payment stayed ${payment.status}.`);
      await this.checkSinglePaymentWithBank(payment);
      logEvent('Safe resend completed', `Worker received NOT_FOUND, resent same reference, and moved to ${payment.status}.`);

      const debitRequestsToBank = this.bank.countDebitRequestsForReference(paymentId);
      const debitsTaken = this.bank.countDebitsForReference(paymentId);
      const passed = payment.status === 'SUCCEEDED' && debitRequestsToBank === 1 && debitsTaken === 1;

      return {
        scenarioId,
        title: 'Request lost before the bank',
        subtitle: 'Worker receives NOT_FOUND and safely resends the exact same reference.',
        passed,
        ranAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        requestsSent: 1,
        paymentsCreated: 1,
        debitRequestsToBank,
        debitsTaken,
        finalStatus: payment.status,
        needsReview: payment.needsReview,
        paymentId,
        orderId,
        summaryLine: 'Dropped before bank -> NOT_FOUND -> Resent same reference -> Succeeded',
        eventLog,
      };
    }

    if (scenarioId === 'repeat_webhook') {
      const idemKey = `proof-repeat-${suffix}`;
      logEvent('Create payment', `Submitting payment for ${orderId} with repeat@paylite.`);
      const res = await this.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: idemKey,
        amountPaise: 75000,
        currency: 'INR',
        orderId,
        payerVpa: 'repeat@paylite',
        note: `Proof Lab duplicate webhook test (${orderId})`,
        fastProofMode: true,
        suppressAutoWebhook: true,
      });
      const paymentId = String(res.body.id);
      const payment = this.payments.get(paymentId)!;
      const eventId = `evt_prf_${suffix}`;
      const rawBody = JSON.stringify({
        eventId,
        reference: paymentId,
        outcome: 'APPROVED',
        amountPaise: 75000,
        debitRef: payment.debitRef,
        merchantId: DEMO_MERCHANT_ID,
      });
      logEvent('Deliver 5 signed copies', `Sending event ${eventId} five times with fresh HMAC-SHA256 signatures.`);
      const dispositions: string[] = [];
      for (let i = 0; i < 5; i++) {
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = signWebhookBody(rawBody, ts, this.webhookSecret);
        const whRes = this.receiveWebhook({ rawBody, timestampHeader: ts, signatureHeader: sig });
        dispositions.push(String(whRes.body.disposition));
      }
      const transitionsToSucceeded = this.history.filter(
        (h) => h.paymentId === paymentId && h.fromStatus === 'PENDING' && h.toStatus === 'SUCCEEDED',
      ).length;
      logEvent('Deduplication result', `Dispositions: ${dispositions.join(', ')}. Status changes to Succeeded: ${transitionsToSucceeded}.`);

      const debitRequestsToBank = this.bank.countDebitRequestsForReference(paymentId);
      const debitsTaken = this.bank.countDebitsForReference(paymentId);
      const passed =
        payment.status === 'SUCCEEDED' &&
        transitionsToSucceeded === 1 &&
        debitsTaken === 1 &&
        dispositions.filter((d) => d === 'APPLIED').length === 1 &&
        dispositions.filter((d) => d === 'DUPLICATE').length === 4;

      return {
        scenarioId,
        title: 'Same webhook 5 times',
        subtitle: 'Duplicate signed events are recorded and apply at most one transition.',
        passed,
        ranAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        requestsSent: 5,
        paymentsCreated: 1,
        debitRequestsToBank,
        debitsTaken,
        finalStatus: payment.status,
        needsReview: payment.needsReview,
        paymentId,
        orderId,
        summaryLine: `1× Applied · 4× Duplicate ignored · ${transitionsToSucceeded} status transition`,
        eventLog,
      };
    }

    // flip_contradiction
    const idemKey = `proof-flip-${suffix}`;
    logEvent('Create payment', `Submitting payment for ${orderId} with flip@paylite.`);
    const res = await this.createPayment({
      merchantId: DEMO_MERCHANT_ID,
      idempotencyKey: idemKey,
      amountPaise: 125000,
      currency: 'INR',
      orderId,
      payerVpa: 'flip@paylite',
      note: `Proof Lab contradiction test (${orderId})`,
      fastProofMode: true,
      suppressAutoWebhook: true,
    });
    const paymentId = String(res.body.id);
    const payment = this.payments.get(paymentId)!;
    // Deliver contradictory signed DECLINED webhook deterministically
    const flipEventId = `evt_flip_${suffix}`;
    const rawBody = JSON.stringify({
      eventId: flipEventId,
      reference: paymentId,
      outcome: 'DECLINED',
      amountPaise: 125000,
      debitRef: payment.debitRef,
      merchantId: DEMO_MERCHANT_ID,
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signWebhookBody(rawBody, ts, this.webhookSecret);
    this.receiveWebhook({ rawBody, timestampHeader: ts, signatureHeader: sig });

    logEvent('Contradiction handled', `Payment kept ${payment.status}; flagged for Review Queue without overwriting status.`);
    const debitRequestsToBank = this.bank.countDebitRequestsForReference(paymentId);
    const debitsTaken = this.bank.countDebitsForReference(paymentId);
    const passed = payment.status === 'SUCCEEDED' && payment.needsReview && debitsTaken === 1;

    return {
      scenarioId,
      title: 'Approved then declined',
      subtitle: 'Keeps Succeeded and opens a case in the Review queue.',
      passed,
      ranAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      requestsSent: 1,
      paymentsCreated: 1,
      debitRequestsToBank,
      debitsTaken,
      finalStatus: payment.status,
      needsReview: payment.needsReview,
      paymentId,
      orderId,
      summaryLine: 'Kept Succeeded · Opened contradiction case in Review queue',
      eventLog,
    };
  }
}
