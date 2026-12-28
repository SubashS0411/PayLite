export type PaymentStatus = 'CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED';

export type PaymentEvent =
  | 'SENT_TO_BANK'
  | 'BANK_APPROVED'
  | 'BANK_DECLINED'
  | 'BANK_TIMED_OUT';

export type BankOutcome = 'APPROVED' | 'DECLINED' | 'PROCESSING' | 'NOT_FOUND';

export type Decision = 'APPLY' | 'IGNORE' | 'FLAG_FOR_REVIEW';

export type TimingProfile = 'demo' | 'upi';

export interface Merchant {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface ApiKeySummary {
  id: string;
  prefix: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface StatusHistoryEntry {
  id: string;
  paymentId: string;
  fromStatus: PaymentStatus | null;
  toStatus: PaymentStatus;
  event: string;
  source: 'api' | 'bank_response' | 'webhook' | 'retry_worker' | 'checkout' | 'system';
  title: string;
  detail: string;
  badgeNote?: string;
  at: string;
}

export interface Payment {
  id: string;
  merchantId: string;
  idempotencyKey: string;
  requestHash: string;
  orderId: string;
  amountPaise: number;
  currency: 'INR';
  payerVpa: string;
  note: string;
  status: PaymentStatus;
  needsReview: boolean;
  reviewReason: string | null;
  checkCount: number;
  nextCheckAt: string | null;
  webhookCount: number;
  verifiedWebhookCount: number;
  debitRef: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BankCallLog {
  id: string;
  paymentId: string;
  merchantId: string;
  kind: 'DEBIT' | 'STATUS_CHECK';
  httpStatus: number | null;
  outcome: string;
  debitRef: string | null;
  durationMs: number;
  at: string;
}

export interface PaymentDetailResponse {
  payment: Payment;
  history: StatusHistoryEntry[];
  webhooks: WebhookEventLog[];
  bankCalls?: BankCallLog[];
}

export interface WebhookEventLog {
  eventId: string;
  merchantId: string;
  paymentId: string | null;
  outcome: BankOutcome | null;
  amountPaise: number | null;
  signatureStatus: 'VERIFIED' | 'REJECTED';
  disposition:
    | 'APPLIED'
    | 'DUPLICATE'
    | 'CONTRADICTION'
    | 'AMOUNT_MISMATCH'
    | 'UNKNOWN_PAYMENT'
    | 'BAD_SIGNATURE'
    | 'STALE_TIMESTAMP';
  timestampHeader: string;
  rawPayload: string;
  receivedAt: string;
}

export type PaymentLinkState = 'UNPAID' | 'PAYMENT_IN_PROGRESS' | 'PAID' | 'EXPIRED';

export interface PaymentLink {
  token: string;
  merchantId: string;
  orderId: string;
  amountPaise: number;
  note: string;
  expiresAt: string;
  attemptNumber: number;
  latestPaymentId: string | null;
  createdAt: string;
  state: PaymentLinkState;
  url: string;
}

export interface ReviewCase {
  payment: Payment;
  firstMessage: {
    label: string;
    tone: 'success' | 'error' | 'neutral';
    at: string;
    payload: string;
  };
  secondMessage: {
    label: string;
    tone: 'success' | 'error' | 'neutral';
    at: string;
    payload: string;
  };
  actions: ReviewAction[];
}

export interface ReviewAction {
  id: string;
  paymentId: string;
  note: string;
  actor: string;
  at: string;
}

export interface SimulatorConfig {
  approvePct: number;
  declinePct: number;
  timeoutPct: number;
  responseDelayMs: number;
  webhookDelayMs: number;
  webhookRepeatCount: number;
  sendContradictoryResult: boolean;
  neverSendWebhook: boolean;
  timingProfile: TimingProfile;
}

export interface HourlyBucket {
  hourLabel: string;
  succeeded: number;
  pending: number;
  failed: number;
}

export interface DailyTrendPoint {
  dateKey: string;
  label: string;
  volumePaise: number;
  volumeRupees: number;
  totalCount: number;
  succeededCount: number;
  failedCount: number;
  pendingCount: number;
  successRatePct: number | null;
}

export interface OverviewMetrics {
  collectedTodayPaise: number;
  succeededTodayCount: number;
  successRatePct: number;
  pendingCount: number;
  pendingOverFiveMinCount: number;
  needsReviewCount: number;
  totalPayments: number;
  hourly: HourlyBucket[];
  dailyTrend: DailyTrendPoint[];
  recentPayments: Payment[];
  attentionCases: Array<{
    id: string;
    kind: 'contradiction' | 'pending_long';
    orderId: string;
    paymentId: string;
    amountPaise: number;
    title: string;
    subtitle: string;
  }>;
}

export type ProofScenarioId =
  | 'burst_100'
  | 'silent_bank'
  | 'lost_request'
  | 'repeat_webhook'
  | 'flip_contradiction';

export interface ProofTile {
  index: number;
  httpStatus: number;
  replayed: boolean;
  paymentId: string | null;
}

export interface ProofResult {
  scenarioId: ProofScenarioId;
  title: string;
  subtitle: string;
  passed: boolean;
  ranAt: string;
  durationMs: number;
  requestsSent: number;
  paymentsCreated: number;
  debitRequestsToBank: number;
  debitsTaken: number;
  finalStatus: PaymentStatus;
  needsReview: boolean;
  paymentId: string;
  orderId: string;
  summaryLine: string;
  tiles?: ProofTile[];
  eventLog: Array<{
    at: string;
    label: string;
    detail: string;
  }>;
}

export interface CheckoutThemeSettings {
  accentColor: string;
}

export interface CheckoutView {
  token: string;
  merchantName: string;
  accentColor: string;
  orderId: string;
  amountPaise: number;
  note: string;
  expiresAt: string;
  expired: boolean;
  attemptNumber: number;
  state: 'READY' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
  payment: {
    id: string;
    status: PaymentStatus;
    payerVpa: string;
    createdAt: string;
    updatedAt: string;
    checkCount: number;
    nextCheckAt: string | null;
  } | null;
}

export interface SessionInfo {
  authenticated: boolean;
  merchant: Merchant | null;
  userName: string | null;
  needsReviewCount: number;
  isDemo: boolean;
  csrfToken: string;
}

export const TEST_PAYER_IDS: ReadonlyArray<{
  payerId: string;
  shortLabel: string;
  behaviour: string;
  expectedResult: string;
  tone: 'success' | 'error' | 'review';
}> = [
  {
    payerId: 'success@paylite',
    shortLabel: 'success',
    behaviour: 'Approves at once',
    expectedResult: 'Succeeded',
    tone: 'success',
  },
  {
    payerId: 'decline@paylite',
    shortLabel: 'decline',
    behaviour: 'Declines at once',
    expectedResult: 'Failed',
    tone: 'error',
  },
  {
    payerId: 'slow@paylite',
    shortLabel: 'slow',
    behaviour: 'Answers too late, then sends webhook',
    expectedResult: 'Succeeded',
    tone: 'success',
  },
  {
    payerId: 'silent@paylite',
    shortLabel: 'silent',
    behaviour: 'Takes money and never calls back',
    expectedResult: 'Succeeded (worker)',
    tone: 'success',
  },
  {
    payerId: 'lost@paylite',
    shortLabel: 'lost',
    behaviour: 'Never receives first request',
    expectedResult: 'Succeeded (resend)',
    tone: 'success',
  },
  {
    payerId: 'repeat@paylite',
    shortLabel: 'repeat',
    behaviour: 'Sends same webhook 5 times',
    expectedResult: 'Succeeded (1 change)',
    tone: 'success',
  },
  {
    payerId: 'flip@paylite',
    shortLabel: 'flip',
    behaviour: 'Sends approved, then declined',
    expectedResult: 'Succeeded + Flagged',
    tone: 'review',
  },
];
