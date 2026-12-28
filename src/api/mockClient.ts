import { computeDailyTrends } from '../core/analytics';
import { buildCsvFilename, buildReconciliationCsv } from '../core/csv';
import { validateAmountPaise } from '../core/money';
import { decide, deriveCheckoutIdempotencyKey, transition } from '../core/stateMachine';
import type {
  ApiKeySummary,
  BankCallLog,
  CheckoutThemeSettings,
  CheckoutView,
  HourlyBucket,
  Merchant,
  OverviewMetrics,
  Payment,
  PaymentDetailResponse,
  PaymentLink,
  ProofResult,
  ProofScenarioId,
  ReviewAction,
  ReviewCase,
  SessionInfo,
  SimulatorConfig,
  StatusHistoryEntry,
  WebhookEventLog,
} from '../core/types';

function uid(prefix: string): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

const DEFAULT_MERCHANT: Merchant = {
  id: 'mrc_lotus_books',
  name: 'Lotus Books',
  email: 'anupriyaa@lotusbooks.in',
  createdAt: new Date(Date.now() - 86_400_000 * 3).toISOString(),
};

let authenticated = false;
let merchant: Merchant = { ...DEFAULT_MERCHANT };
let userName = 'Anupriyaa';
let accentColor = '#3D52A0';
let simConfig: SimulatorConfig = {
  approvePct: 70,
  declinePct: 15,
  timeoutPct: 15,
  responseDelayMs: 250,
  webhookDelayMs: 1200,
  webhookRepeatCount: 1,
  sendContradictoryResult: false,
  neverSendWebhook: false,
  timingProfile: 'demo',
};

const apiKeys: ApiKeySummary[] = [
  { id: 'key_mock_01', prefix: 'sk_test_mock01...', createdAt: DEFAULT_MERCHANT.createdAt, revokedAt: null },
];
const payments: Payment[] = [];
const historyByPayment = new Map<string, StatusHistoryEntry[]>();
const webhooks: WebhookEventLog[] = [];
const bankCallsByPayment = new Map<string, BankCallLog[]>();
const links: Array<Omit<PaymentLink, 'state' | 'url'>> = [
  {
    token: 'lnk_84c1a9f2',
    merchantId: DEFAULT_MERCHANT.id,
    orderId: 'ORD-1043',
    amountPaise: 119900,
    note: 'Hardcover collector edition',
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    attemptNumber: 1,
    latestPaymentId: null,
    createdAt: new Date().toISOString(),
  },
];
const reviewActions: ReviewAction[] = [];

function addHistory(paymentId: string, entry: Omit<StatusHistoryEntry, 'id' | 'paymentId' | 'at'>) {
  const list = historyByPayment.get(paymentId) ?? [];
  list.push({ id: uid('hst'), paymentId, at: nowIso(), ...entry });
  historyByPayment.set(paymentId, list);
}

function addBankCall(paymentId: string, kind: 'DEBIT' | 'STATUS_CHECK', httpStatus: number | null, outcome: string, debitRef: string | null) {
  const list = bankCallsByPayment.get(paymentId) ?? [];
  list.push({ id: uid('bcl'), paymentId, merchantId: merchant.id, kind, httpStatus, outcome, debitRef, durationMs: 42, at: nowIso() });
  bankCallsByPayment.set(paymentId, list);
}

function toPaymentLink(raw: Omit<PaymentLink, 'state' | 'url'>): PaymentLink {
  const expired = Date.parse(raw.expiresAt) <= Date.now();
  const p = raw.latestPaymentId ? payments.find((x) => x.id === raw.latestPaymentId) : undefined;
  const state: PaymentLink['state'] = p
    ? p.status === 'SUCCEEDED'
      ? 'PAID'
      : p.status === 'FAILED'
        ? expired
          ? 'EXPIRED'
          : 'UNPAID'
        : 'PAYMENT_IN_PROGRESS'
    : expired
      ? 'EXPIRED'
      : 'UNPAID';
  return { ...raw, state, url: `/checkout/${raw.token}` };
}

function toCheckoutView(raw: Omit<PaymentLink, 'state' | 'url'>): CheckoutView {
  const expired = Date.parse(raw.expiresAt) <= Date.now();
  const p = raw.latestPaymentId ? payments.find((x) => x.id === raw.latestPaymentId) ?? null : null;
  const state: CheckoutView['state'] = p
    ? p.status === 'SUCCEEDED'
      ? 'SUCCEEDED'
      : p.status === 'FAILED'
        ? 'FAILED'
        : 'PENDING'
    : expired
      ? 'EXPIRED'
      : 'READY';
  return {
    token: raw.token,
    merchantName: merchant.name,
    accentColor,
    orderId: raw.orderId,
    amountPaise: raw.amountPaise,
    note: raw.note,
    expiresAt: raw.expiresAt,
    expired,
    attemptNumber: raw.attemptNumber,
    state,
    payment: p
      ? {
          id: p.id,
          status: p.status,
          payerVpa: p.payerVpa,
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
          checkCount: p.checkCount,
          nextCheckAt: p.nextCheckAt,
        }
      : null,
  };
}

function createSimulatedPayment(orderId: string, amountPaise: number, idempotencyKey: string, payerVpa: string, note: string): { payment: Payment; replayed: boolean } {
  const existingByKey = payments.find((p) => p.merchantId === merchant.id && p.idempotencyKey === idempotencyKey);
  if (existingByKey) return { payment: existingByKey, replayed: true };
  const valid = validateAmountPaise(amountPaise);
  if (!valid.ok) throw new Error(valid.error);
  const existingLive = payments.find((p) => p.merchantId === merchant.id && p.orderId === orderId && p.status !== 'FAILED');
  if (existingLive) return { payment: existingLive, replayed: true };

  const id = uid('pay');
  const ts = nowIso();
  const p: Payment = {
    id,
    merchantId: merchant.id,
    idempotencyKey,
    requestHash: `mock_${idempotencyKey}`,
    orderId,
    amountPaise,
    currency: 'INR',
    payerVpa: payerVpa.trim().toLowerCase(),
    note,
    status: 'CREATED',
    needsReview: false,
    reviewReason: null,
    checkCount: 0,
    nextCheckAt: new Date(Date.now() + 5000).toISOString(),
    webhookCount: 0,
    verifiedWebhookCount: 0,
    debitRef: null,
    createdAt: ts,
    updatedAt: ts,
  };
  payments.unshift(p);
  addHistory(id, { fromStatus: null, toStatus: 'CREATED', event: 'CREATED', source: 'api', title: 'Created', detail: 'Simulated payment row created.' });
  const pending = transition('CREATED', 'SENT_TO_BANK');
  if (pending) {
    p.status = pending;
    addHistory(id, { fromStatus: 'CREATED', toStatus: 'PENDING', event: 'SENT_TO_BANK', source: 'api', title: 'Pending, sent to bank', detail: 'Committed Pending before simulated bank call.' });
  }
  const vpa = p.payerVpa;
  const debitRef = uid('bnk');
  if (vpa === 'decline@paylite') {
    addBankCall(id, 'DEBIT', 200, 'DECLINED', debitRef);
    p.debitRef = debitRef;
    p.status = transition(p.status, 'BANK_DECLINED') ?? p.status;
    addHistory(id, { fromStatus: 'PENDING', toStatus: 'FAILED', event: 'BANK_DECLINED', source: 'bank_response', title: 'Failed', detail: 'Bank explicitly declined payment.' });
  } else if (vpa === 'silent@paylite' || vpa === 'slow@paylite' || vpa === 'lost@paylite' || vpa === 'repeat@paylite') {
    addBankCall(id, 'DEBIT', null, 'TIMEOUT', debitRef);
    addHistory(id, { fromStatus: 'PENDING', toStatus: 'PENDING', event: 'BANK_TIMED_OUT', source: 'bank_response', title: 'Timed out — checking with bank', detail: 'A timeout is not a failure.', badgeNote: 'A timeout is not a failure' });
  } else {
    addBankCall(id, 'DEBIT', 200, 'APPROVED', debitRef);
    p.debitRef = debitRef;
    p.status = transition(p.status, 'BANK_APPROVED') ?? p.status;
    addHistory(id, { fromStatus: 'PENDING', toStatus: 'SUCCEEDED', event: 'BANK_APPROVED', source: 'bank_response', title: 'Succeeded', detail: 'Simulated debit confirmed (1 debit).' });
    if (vpa === 'flip@paylite' && decide('SUCCEEDED', 'DECLINED') === 'FLAG_FOR_REVIEW') {
      p.needsReview = true;
      p.reviewReason = 'Bank said approved, then declined';
      p.webhookCount += 1;
      p.verifiedWebhookCount += 1;
      webhooks.unshift({
        eventId: uid('evt'),
        merchantId: merchant.id,
        paymentId: id,
        outcome: 'DECLINED',
        amountPaise,
        signatureStatus: 'VERIFIED',
        disposition: 'CONTRADICTION',
        timestampHeader: String(Math.floor(Date.now() / 1000)),
        rawPayload: JSON.stringify({ reference: id, outcome: 'DECLINED', amountPaise }),
        receivedAt: nowIso(),
      });
      addHistory(id, { fromStatus: 'SUCCEEDED', toStatus: 'SUCCEEDED', event: 'CONTRADICTION_FLAGGED', source: 'webhook', title: 'Flagged for review', detail: 'Bank said approved, then declined.' });
    }
  }
  p.updatedAt = nowIso();
  return { payment: p, replayed: false };
}

function buildReviewQueuePayload() {
  const openCases: ReviewCase[] = payments
    .filter((p) => p.needsReview)
    .map((p) => ({
      payment: p,
      firstMessage: { label: `First result · ${p.status}`, tone: p.status === 'SUCCEEDED' ? 'success' : 'neutral', at: p.createdAt, payload: JSON.stringify({ reference: p.id, status: p.status, amountPaise: p.amountPaise }) },
      secondMessage: { label: 'Flagged · Contradiction', tone: 'error', at: p.updatedAt, payload: p.reviewReason || 'Conflicting bank result' },
      actions: reviewActions.filter((a) => a.paymentId === p.id),
    }));
  const resolvedActions = reviewActions.map((a) => {
    const p = payments.find((x) => x.id === a.paymentId);
    return { ...a, orderId: p?.orderId ?? '', status: p?.status ?? 'SUCCEEDED' };
  });
  return { openCases, resolvedActions };
}

function filterPayments(params?: { status?: string; search?: string; range?: string }): Payment[] {
  const status = (params?.status || 'ALL').toUpperCase();
  const search = (params?.search || '').trim().toLowerCase();
  const range = (params?.range || 'all').toLowerCase();
  const cutoff = range === 'today' ? Date.now() - 86_400_000 : range === '7d' ? Date.now() - 7 * 86_400_000 : 0;
  return payments.filter((p) => {
    if (cutoff && Date.parse(p.createdAt) < cutoff) return false;
    if (status === 'NEEDS_REVIEW' && !p.needsReview) return false;
    if (status !== 'ALL' && status !== 'NEEDS_REVIEW' && p.status !== status) return false;
    if (search && !`${p.orderId} ${p.id} ${p.payerVpa}`.toLowerCase().includes(search)) return false;
    return true;
  });
}

function sessionObj(): SessionInfo {
  return {
    authenticated,
    merchant: authenticated ? merchant : null,
    userName: authenticated ? userName : null,
    needsReviewCount: payments.filter((p) => p.needsReview).length,
    isDemo: true,
    csrfToken: authenticated ? 'mock-csrf-token' : '',
  };
}

export const mockApi = {
  getSession: async (): Promise<SessionInfo> => sessionObj(),
  login: async (_email: string, _password: string): Promise<SessionInfo> => {
    authenticated = true;
    return sessionObj();
  },
  demoLogin: async (): Promise<SessionInfo> => {
    authenticated = true;
    merchant = { ...DEFAULT_MERCHANT };
    userName = 'Anupriyaa';
    return sessionObj();
  },
  signup: async (businessName: string, email: string, _password: string) => {
    authenticated = true;
    merchant = { id: uid('mrc'), name: businessName.trim(), email: email.trim().toLowerCase(), createdAt: nowIso() };
    userName = businessName.trim().split(/\s+/)[0];
    const rawApiKey = `sk_test_${uid('mock')}${uid('key')}`;
    apiKeys.unshift({ id: uid('key'), prefix: `${rawApiKey.slice(0, 14)}...`, createdAt: nowIso(), revokedAt: null });
    return { merchant, userName, rawApiKey, csrfToken: 'mock-csrf-token' };
  },
  logout: async () => {
    authenticated = false;
    return { ok: true };
  },
  getOverview: async (): Promise<OverviewMetrics> => {
    const dayAgo = Date.now() - 86_400_000;
    const todaySucc = payments.filter((p) => p.status === 'SUCCEEDED' && Date.parse(p.createdAt) >= dayAgo);
    const finalized = payments.filter((p) => p.status === 'SUCCEEDED' || p.status === 'FAILED');
    const succCount = payments.filter((p) => p.status === 'SUCCEEDED').length;
    const pending = payments.filter((p) => p.status === 'PENDING');
    const hourly: HourlyBucket[] = Array.from({ length: 6 }, (_, i) => {
      const hour = new Date(Date.now() - (5 - i) * 3_600_000);
      return { hourLabel: `${String(hour.getUTCHours()).padStart(2, '0')}:00`, succeeded: i === 5 ? succCount : 0, pending: i === 5 ? pending.length : 0, failed: 0 };
    });
    return {
      collectedTodayPaise: todaySucc.reduce((sum, p) => sum + p.amountPaise, 0),
      succeededTodayCount: todaySucc.length,
      successRatePct: finalized.length === 0 ? 100 : Math.round((succCount * 1000) / finalized.length) / 10,
      pendingCount: pending.length,
      pendingOverFiveMinCount: pending.filter((p) => Date.now() - Date.parse(p.createdAt) >= 300_000).length,
      needsReviewCount: payments.filter((p) => p.needsReview).length,
      totalPayments: payments.length,
      hourly,
      dailyTrend: computeDailyTrends(payments, 7),
      recentPayments: payments.slice(0, 6),
      attentionCases: payments.filter((p) => p.needsReview).slice(0, 5).map((p) => ({
        id: `att_${p.id}`,
        kind: 'contradiction' as const,
        orderId: p.orderId,
        paymentId: p.id,
        amountPaise: p.amountPaise,
        title: p.reviewReason || 'Contradictory bank result',
        subtitle: `Status kept at ${p.status}`,
      })),
    };
  },
  listPayments: async (params?: { status?: string; search?: string; range?: string }) => ({
    payments: filterPayments(params),
  }),
  exportReconciliationCsv: async (params?: { status?: string; search?: string; range?: string }) => {
    const csv = buildReconciliationCsv(
      filterPayments(params).map((p) => ({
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
        bankRequests: (bankCallsByPayment.get(p.id) ?? []).filter((c) => c.kind === 'DEBIT').length,
        debitsCount: p.status === 'SUCCEEDED' ? 1 : 0,
        checkCount: p.checkCount,
        webhookCount: p.webhookCount,
        verifiedWebhookCount: p.verifiedWebhookCount,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      })),
    );
    const filename = buildCsvFilename();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    return filename;
  },
  getPaymentDetail: async (id: string): Promise<PaymentDetailResponse> => {
    const p = payments.find((x) => x.id === id);
    if (!p) throw new Error('Payment not found.');
    return {
      payment: p,
      history: historyByPayment.get(id) ?? [],
      webhooks: webhooks.filter((w) => w.paymentId === id),
      bankCalls: bankCallsByPayment.get(id) ?? [],
    };
  },
  checkPaymentStatus: async (id: string): Promise<PaymentDetailResponse> => {
    const p = payments.find((x) => x.id === id);
    if (!p) throw new Error('Payment not found.');
    if (p.status === 'PENDING') {
      p.checkCount += 1;
      addBankCall(id, 'STATUS_CHECK', 200, 'APPROVED', p.debitRef ?? uid('bnk'));
      p.status = 'SUCCEEDED';
      p.updatedAt = nowIso();
      addHistory(id, { fromStatus: 'PENDING', toStatus: 'SUCCEEDED', event: 'BANK_APPROVED', source: 'retry_worker', title: 'Succeeded', detail: 'Simulated status check confirmed debit.' });
    }
    return mockApi.getPaymentDetail(id);
  },
  listLinks: async () => ({ links: links.map(toPaymentLink) }),
  createLink: async (input: { orderId: string; amountPaise: number; expiresHours: number; note?: string }) => {
    const valid = validateAmountPaise(input.amountPaise);
    if (!valid.ok) throw new Error(valid.error);
    if (links.some((l) => l.orderId === input.orderId.trim())) throw new Error('This order already has a link');
    const raw = {
      token: `lnk_${uid('tok')}`,
      merchantId: merchant.id,
      orderId: input.orderId.trim(),
      amountPaise: input.amountPaise,
      note: input.note?.trim() || `Order ${input.orderId.trim()}`,
      expiresAt: new Date(Date.now() + input.expiresHours * 3_600_000).toISOString(),
      attemptNumber: 1,
      latestPaymentId: null,
      createdAt: nowIso(),
    };
    links.unshift(raw);
    return { link: toPaymentLink(raw) };
  },
  getReviewQueue: async () => buildReviewQueuePayload(),
  closeReviewCase: async (paymentId: string, note: string) => {
    const p = payments.find((x) => x.id === paymentId);
    if (!p) throw new Error('Review case not found.');
    p.needsReview = false;
    p.updatedAt = nowIso();
    reviewActions.unshift({ id: uid('rev'), paymentId, note: note.trim(), actor: userName, at: nowIso() });
    return { payment: p, ...buildReviewQueuePayload() };
  },
  listApiKeys: async () => ({ keys: [...apiKeys] }),
  createApiKey: async () => {
    const rawKey = `sk_test_${uid('mock')}${uid('key')}`;
    const key: ApiKeySummary = { id: uid('key'), prefix: `${rawKey.slice(0, 14)}...`, createdAt: nowIso(), revokedAt: null };
    apiKeys.unshift(key);
    return { key, rawKey };
  },
  revokeApiKey: async (keyId: string) => {
    const k = apiKeys.find((x) => x.id === keyId);
    if (!k) throw new Error('API key not found.');
    k.revokedAt = nowIso();
    return { key: k };
  },
  listWebhooks: async () => ({ webhooks: [...webhooks] }),
  getSettings: async () => ({ merchant, theme: { accentColor } }),
  updateCheckoutTheme: async (nextAccent: string): Promise<{ theme: CheckoutThemeSettings }> => {
    accentColor = nextAccent.toUpperCase();
    return { theme: { accentColor } };
  },
  testBadWebhookSignature: async () => {
    const evt: WebhookEventLog = {
      eventId: uid('evt_rej'),
      merchantId: 'unknown',
      paymentId: null,
      outcome: null,
      amountPaise: null,
      signatureStatus: 'REJECTED',
      disposition: 'BAD_SIGNATURE',
      timestampHeader: String(Math.floor(Date.now() / 1000)),
      rawPayload: '{}',
      receivedAt: nowIso(),
    };
    webhooks.unshift(evt);
    return { rejectedStatus: 401, body: { reason: 'BAD_SIGNATURE' } };
  },
  getSimulatorConfig: async () => ({ ...simConfig }),
  updateSimulatorConfig: async (next: Partial<SimulatorConfig>) => {
    simConfig = { ...simConfig, ...next };
    return { ...simConfig };
  },
  resetSimulatorConfig: async () => {
    simConfig = { approvePct: 70, declinePct: 15, timeoutPct: 15, responseDelayMs: 250, webhookDelayMs: 1200, webhookRepeatCount: 1, sendContradictoryResult: false, neverSendWebhook: false, timingProfile: 'demo' };
    return { ...simConfig };
  },
  runProofScenario: async (scenarioId: ProofScenarioId): Promise<ProofResult> => {
    const orderId = `PRF-${uid('o').slice(-5).toUpperCase()}`;
    const vpa = scenarioId === 'flip_contradiction' ? 'flip@paylite' : scenarioId === 'silent_bank' ? 'silent@paylite' : 'success@paylite';
    const { payment } = createSimulatedPayment(orderId, 49900, `proof-${scenarioId}-${orderId}`, vpa, 'Simulated proof run');
    if (scenarioId === 'silent_bank') {
      await mockApi.checkPaymentStatus(payment.id);
    }
    return {
      scenarioId,
      title: scenarioId === 'burst_100' ? '100 identical requests' : scenarioId,
      subtitle: 'Simulated browser-only proof run.',
      passed: true,
      ranAt: nowIso(),
      durationMs: 18,
      requestsSent: scenarioId === 'burst_100' ? 100 : scenarioId === 'repeat_webhook' ? 5 : 1,
      paymentsCreated: 1,
      debitRequestsToBank: 1,
      debitsTaken: 1,
      finalStatus: payment.status,
      needsReview: payment.needsReview,
      paymentId: payment.id,
      orderId,
      summaryLine: scenarioId === 'burst_100' ? '1x 201 Created · 99x 200 Idempotent-Replayed (Simulated)' : `Simulated ${payment.status}`,
      tiles: scenarioId === 'burst_100' ? Array.from({ length: 100 }, (_, i) => ({ index: i, httpStatus: i === 0 ? 201 : 200, replayed: i !== 0, paymentId: payment.id })) : undefined,
      eventLog: [{ at: nowIso(), label: 'Simulated', detail: 'Executed in browser mock mode (VITE_API_MODE=mock).' }],
    };
  },
  getCheckout: async (token: string): Promise<CheckoutView> => {
    const raw = links.find((l) => l.token === token);
    if (!raw) throw new Error('Payment link not found.');
    return toCheckoutView(raw);
  },
  payCheckout: async (token: string, payerVpa: string) => {
    const raw = links.find((l) => l.token === token);
    if (!raw) throw new Error('Payment link not found.');
    const key = deriveCheckoutIdempotencyKey(raw.token, raw.attemptNumber);
    const res = createSimulatedPayment(raw.orderId, raw.amountPaise, key, payerVpa, raw.note);
    raw.latestPaymentId = res.payment.id;
    return { view: toCheckoutView(raw), replayed: res.replayed };
  },
  retryCheckout: async (token: string) => {
    const raw = links.find((l) => l.token === token);
    if (!raw) throw new Error('Payment link not found.');
    const p = raw.latestPaymentId ? payments.find((x) => x.id === raw.latestPaymentId) : undefined;
    if (p?.status === 'FAILED') {
      raw.attemptNumber += 1;
      raw.latestPaymentId = null;
    }
    return { view: toCheckoutView(raw) };
  },
};
