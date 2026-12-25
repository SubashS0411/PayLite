import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCsvFilename,
  buildReconciliationCsv,
  escapeCsvCell,
  paiseToDecimalString,
  type ReconciliationRow,
} from './csv.ts';

test('escapeCsvCell handles commas, quotes, newlines, and nulls', () => {
  assert.equal(escapeCsvCell(''), '');
  assert.equal(escapeCsvCell(null), '');
  assert.equal(escapeCsvCell(undefined), '');
  assert.equal(escapeCsvCell('ORD-1042'), 'ORD-1042');
  assert.equal(escapeCsvCell('approved, then declined'), '"approved, then declined"');
  assert.equal(escapeCsvCell('note "quoted"'), '"note ""quoted"""');
  assert.equal(escapeCsvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(escapeCsvCell(49900), '49900');
});

test('escapeCsvCell neutralizes spreadsheet formula injection', () => {
  assert.equal(escapeCsvCell('=cmd|"/c calc"!A0'), '"\'=cmd|""/c calc""!A0"');
  assert.equal(escapeCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");
  assert.equal(escapeCsvCell('-1+2'), "'-1+2");
  assert.equal(escapeCsvCell('@IMPORTXML()'), "'@IMPORTXML()");
  // Numeric negatives remain raw numbers (not string formula injection)
  assert.equal(escapeCsvCell(-100), '-100');
});

test('paiseToDecimalString converts integer paise without floating point', () => {
  assert.equal(paiseToDecimalString(0), '0.00');
  assert.equal(paiseToDecimalString(5), '0.05');
  assert.equal(paiseToDecimalString(49900), '499.00');
  assert.equal(paiseToDecimalString(12345678), '123456.78');
  assert.equal(paiseToDecimalString(100), '1.00');
});

test('buildReconciliationCsv outputs header and properly formatted rows with CRLF', () => {
  const rows: ReconciliationRow[] = [
    {
      paymentId: 'pay_9f82a1c4e710',
      orderId: 'ORD-1042',
      idempotencyKey: 'ORD-1042-attempt-1',
      amountPaise: 49900,
      currency: 'INR',
      payerVpa: 'slow@paylite',
      status: 'SUCCEEDED',
      needsReview: false,
      reviewReason: null,
      debitRef: 'bnk_74a92f1e',
      bankRequests: 1,
      debitsCount: 1,
      checkCount: 1,
      webhookCount: 1,
      verifiedWebhookCount: 1,
      createdAt: '2026-12-25T11:18:02.000Z',
      updatedAt: '2026-12-25T11:18:14.000Z',
    },
    {
      paymentId: 'pay_6e52f1b9d203',
      orderId: 'ORD-1038',
      idempotencyKey: 'ORD-1038-attempt-1',
      amountPaise: 125000,
      currency: 'INR',
      payerVpa: 'flip@paylite',
      status: 'SUCCEEDED',
      needsReview: true,
      reviewReason: 'Bank said approved, then declined',
      debitRef: 'bnk_88210',
      bankRequests: 1,
      debitsCount: 1,
      checkCount: 0,
      webhookCount: 1,
      verifiedWebhookCount: 1,
      createdAt: '2026-12-25T10:54:00.000Z',
      updatedAt: '2026-12-25T10:54:04.000Z',
    },
  ];
  const csv = buildReconciliationCsv(rows);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^Payment ID,Order ID,Idempotency Key,Amount \(INR\)/);
  assert.ok(lines[1].includes('499.00,49900,INR,slow@paylite,SUCCEEDED,No,,bnk_74a92f1e,1,1,1,1,1,'));
  assert.ok(lines[2].includes('"Bank said approved, then declined"'));
});

test('buildCsvFilename returns ISO date filename', () => {
  const filename = buildCsvFilename(new Date('2026-12-25T10:00:00.000Z'));
  assert.match(filename, /^paylite-reconciliation-\d{4}-\d{2}-\d{2}\.csv$/);
});
