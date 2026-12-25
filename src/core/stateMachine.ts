import type { BankOutcome, Decision, PaymentEvent, PaymentStatus, TimingProfile } from './types.ts';

export const ALL_STATUSES: readonly PaymentStatus[] = ['CREATED', 'PENDING', 'SUCCEEDED', 'FAILED'];
export const ALL_EVENTS: readonly PaymentEvent[] = [
  'SENT_TO_BANK',
  'BANK_APPROVED',
  'BANK_DECLINED',
  'BANK_TIMED_OUT',
];

/**
 * Exhaustive PayLite payment state machine (PRD T14).
 * Exactly 4 (status, event) pairs are valid; the other 12 are rejected (null).
 *
 * Valid transitions:
 *   CREATED + SENT_TO_BANK    -> PENDING
 *   PENDING + BANK_APPROVED   -> SUCCEEDED
 *   PENDING + BANK_DECLINED   -> FAILED
 *   PENDING + BANK_TIMED_OUT  -> PENDING
 */
export function transition(status: PaymentStatus, event: PaymentEvent): PaymentStatus | null {
  switch (status) {
    case 'CREATED':
      switch (event) {
        case 'SENT_TO_BANK':
          return 'PENDING';
        case 'BANK_APPROVED':
        case 'BANK_DECLINED':
        case 'BANK_TIMED_OUT':
          return null;
      }
      break;
    case 'PENDING':
      switch (event) {
        case 'SENT_TO_BANK':
          return null;
        case 'BANK_APPROVED':
          return 'SUCCEEDED';
        case 'BANK_DECLINED':
          return 'FAILED';
        case 'BANK_TIMED_OUT':
          return 'PENDING';
      }
      break;
    case 'SUCCEEDED':
      switch (event) {
        case 'SENT_TO_BANK':
        case 'BANK_APPROVED':
        case 'BANK_DECLINED':
        case 'BANK_TIMED_OUT':
          return null;
      }
      break;
    case 'FAILED':
      switch (event) {
        case 'SENT_TO_BANK':
        case 'BANK_APPROVED':
        case 'BANK_DECLINED':
        case 'BANK_TIMED_OUT':
          return null;
      }
      break;
  }
  return null;
}

/**
 * Decides how PayLite responds to a bank result given the payment's current status.
 * Matches every row of the PRD's bank-result table (pp. 3–4).
 */
export function decide(status: PaymentStatus, bankOutcome: BankOutcome): Decision {
  switch (status) {
    case 'PENDING':
      switch (bankOutcome) {
        case 'APPROVED':
        case 'DECLINED':
        case 'PROCESSING':
        case 'NOT_FOUND':
          return 'APPLY';
      }
      break;
    case 'SUCCEEDED':
      switch (bankOutcome) {
        case 'APPROVED':
          return 'IGNORE'; // Duplicate confirmation
        case 'DECLINED':
          return 'FLAG_FOR_REVIEW'; // Contradiction
        case 'PROCESSING':
        case 'NOT_FOUND':
          return 'IGNORE';
      }
      break;
    case 'FAILED':
      switch (bankOutcome) {
        case 'DECLINED':
          return 'IGNORE'; // Duplicate decline
        case 'APPROVED':
          return 'FLAG_FOR_REVIEW'; // Contradiction
        case 'PROCESSING':
        case 'NOT_FOUND':
          return 'IGNORE';
      }
      break;
    case 'CREATED':
      switch (bankOutcome) {
        case 'APPROVED':
        case 'DECLINED':
          return 'FLAG_FOR_REVIEW';
        case 'PROCESSING':
        case 'NOT_FOUND':
          return 'FLAG_FOR_REVIEW';
      }
      break;
  }
  return 'FLAG_FOR_REVIEW';
}

export function isTerminalStatus(status: PaymentStatus): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED';
}

/**
 * Computes the next retry delay in milliseconds and whether to flag for review.
 * - Demo profile: 5s, 10s, 20s, 40s, 80s, then 5m (flag after 10 checks; for fast live UX we use 2.2s first check when fastMode is set).
 * - UPI-like profile: 90s, 10m, 60m (flag after 3 checks).
 * Neither profile ever marks an unknown payment as FAILED.
 */
export function computeRetrySchedule(
  profile: TimingProfile,
  completedChecks: number,
  jitterFactor = 0,
): { delayMs: number; shouldFlagForReview: boolean } {
  const boundedJitter = Math.max(-0.2, Math.min(0.2, jitterFactor));
  if (profile === 'upi') {
    const delays = [90_000, 10 * 60_000, 60 * 60_000];
    const idx = Math.min(completedChecks, delays.length - 1);
    const delayMs = Math.round(delays[idx] * (1 + boundedJitter));
    return { delayMs, shouldFlagForReview: completedChecks >= 3 };
  }
  const demoDelays = [5_000, 10_000, 20_000, 40_000, 80_000, 300_000];
  const idx = Math.min(completedChecks, demoDelays.length - 1);
  const delayMs = Math.round(demoDelays[idx] * (1 + boundedJitter));
  return { delayMs, shouldFlagForReview: completedChecks >= 10 };
}

/**
 * Derives a deterministic idempotency key for hosted checkout from the payment link token and attempt number.
 * Ensures double-click, browser refresh, and second tab always reuse the exact same key.
 */
export function deriveCheckoutIdempotencyKey(linkToken: string, attemptNumber: number): string {
  return `lnk_${linkToken}_attempt_${attemptNumber}`;
}
