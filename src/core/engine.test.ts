import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_EVENTS,
  ALL_STATUSES,
  computeRetrySchedule,
  decide,
  deriveCheckoutIdempotencyKey,
  transition,
} from './stateMachine.ts';
import { formatINR, parseRupeesToPaise, validateAmountPaise } from './money.ts';
import { isValidEmail, isValidOrderId, isValidPayerVpa } from './validation.ts';
import type { BankOutcome, PaymentEvent, PaymentStatus } from './types.ts';

test('T14: all 16 status-event pairs yield exactly 4 valid transitions and 12 rejections', () => {
  const validPairs = new Map<string, PaymentStatus>([
    ['CREATED::SENT_TO_BANK', 'PENDING'],
    ['PENDING::BANK_APPROVED', 'SUCCEEDED'],
    ['PENDING::BANK_DECLINED', 'FAILED'],
    ['PENDING::BANK_TIMED_OUT', 'PENDING'],
  ]);

  let validCount = 0;
  let rejectedCount = 0;

  for (const s of ALL_STATUSES) {
    for (const e of ALL_EVENTS) {
      const next = transition(s, e);
      const key = `${s}::${e}`;
      if (validPairs.has(key)) {
        assert.equal(next, validPairs.get(key), `Expected valid transition for ${key}`);
        validCount += 1;
      } else {
        assert.equal(next, null, `Expected rejected transition for ${key}`);
        rejectedCount += 1;
      }
    }
  }

  assert.equal(validCount, 4);
  assert.equal(rejectedCount, 12);
});

test('decide() follows every row of the PRD bank-result table', () => {
  const outcomes: BankOutcome[] = ['APPROVED', 'DECLINED', 'PROCESSING', 'NOT_FOUND'];
  for (const o of outcomes) {
    assert.equal(decide('PENDING', o), 'APPLY');
    assert.equal(decide('CREATED', o), 'FLAG_FOR_REVIEW');
  }
  assert.equal(decide('SUCCEEDED', 'APPROVED'), 'IGNORE');
  assert.equal(decide('SUCCEEDED', 'DECLINED'), 'FLAG_FOR_REVIEW');
  assert.equal(decide('FAILED', 'DECLINED'), 'IGNORE');
  assert.equal(decide('FAILED', 'APPROVED'), 'FLAG_FOR_REVIEW');
});

test('10,000 seeded random event sequences prove SUCCEEDED and FAILED never change', () => {
  let seed = 42;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const statuses: PaymentStatus[] = [...ALL_STATUSES];
  const events: PaymentEvent[] = [...ALL_EVENTS];

  for (let i = 0; i < 10_000; i++) {
    let current = statuses[Math.floor(nextRand() * statuses.length)];
    for (let step = 0; step < 5; step++) {
      const ev = events[Math.floor(nextRand() * events.length)];
      const next = transition(current, ev);
      if (current === 'SUCCEEDED' || current === 'FAILED') {
        assert.equal(next, null, `Terminal state ${current} must reject event ${ev}`);
      }
      if (next !== null) {
        current = next;
      }
    }
  }
});

test('T11: whole paise only — rejects decimals and formats INR with Indian grouping', () => {
  assert.equal(formatINR(12345678), '₹1,23,456.78');
  assert.equal(formatINR(49900), '₹499.00');
  assert.equal(formatINR(100), '₹1.00');

  assert.deepEqual(parseRupeesToPaise('499'), { ok: true, paise: 49900 });
  assert.deepEqual(parseRupeesToPaise('1,250.50'), { ok: true, paise: 125050 });
  assert.deepEqual(parseRupeesToPaise('499.5'), { ok: true, paise: 49950 });

  assert.equal(parseRupeesToPaise('10.123').ok, false);
  assert.equal(parseRupeesToPaise('0.99').ok, false);
  assert.equal(parseRupeesToPaise('100000.01').ok, false);
  assert.equal(parseRupeesToPaise('-50').ok, false);

  assert.equal(validateAmountPaise(100.5).ok, false);
  assert.equal(validateAmountPaise(50).ok, false);
  assert.equal(validateAmountPaise(10_000_001).ok, false);
  assert.deepEqual(validateAmountPaise(49900), { ok: true, paise: 49900 });
});

test('checkout idempotency key derivation and retry profiles behave per PRD', () => {
  assert.equal(deriveCheckoutIdempotencyKey('lnk_abc', 1), 'lnk_lnk_abc_attempt_1');
  assert.equal(deriveCheckoutIdempotencyKey('lnk_abc', 1), deriveCheckoutIdempotencyKey('lnk_abc', 1));
  assert.notEqual(deriveCheckoutIdempotencyKey('lnk_abc', 1), deriveCheckoutIdempotencyKey('lnk_abc', 2));

  assert.equal(computeRetrySchedule('upi', 0).delayMs, 90_000);
  assert.equal(computeRetrySchedule('upi', 3).shouldFlagForReview, true);
  assert.equal(computeRetrySchedule('demo', 0).delayMs, 5_000);
  assert.equal(computeRetrySchedule('demo', 9).shouldFlagForReview, false);
  assert.equal(computeRetrySchedule('demo', 10).shouldFlagForReview, true);
});

test('input validation helpers accept valid formats and reject malformed values', () => {
  assert.equal(isValidEmail('anupriyaa@lotusbooks.in'), true);
  assert.equal(isValidEmail('anupriyaa@lotusbooks'), false);
  assert.equal(isValidPayerVpa('success@paylite'), true);
  assert.equal(isValidPayerVpa('not-a-vpa'), false);
  assert.equal(isValidOrderId('ORD-1042'), true);
  assert.equal(isValidOrderId('x'), false);
});
