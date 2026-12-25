import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_MERCHANT_ID, PayLiteEngine } from './engine.ts';
import { signWebhookBody } from './bank.ts';

test('T1: 100 concurrent identical requests create 1 payment, 1 bank call, 1 debit', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const results = await Promise.all(
    Array.from({ length: 100 }, () =>
      engine.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: 't1-idem-key',
        amountPaise: 49900,
        currency: 'INR',
        orderId: 'ORD-T1-TEST',
        payerVpa: 'success@paylite',
        fastProofMode: true,
      }),
    ),
  );

  const created = results.filter((r) => r.httpStatus === 201);
  const replayed = results.filter((r) => r.httpStatus === 200 && r.replayed);
  const ids = new Set(results.map((r) => String(r.body.id)));
  const paymentId = Array.from(ids)[0];

  assert.equal(created.length, 1);
  assert.equal(replayed.length, 99);
  assert.equal(ids.size, 1);
  assert.equal(engine.bank.countDebitRequestsForReference(paymentId), 1);
  assert.equal(engine.bank.countDebitsForReference(paymentId), 1);
});

test('T2 & T3: changed amount returns 422; different key for same live order returns 409', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const first = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't2-key-1',
    amountPaise: 50000,
    currency: 'INR',
    orderId: 'ORD-T2-TEST',
    payerVpa: 'success@paylite',
    fastProofMode: true,
  });
  assert.equal(first.httpStatus, 201);

  const mismatch = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't2-key-1',
    amountPaise: 60000,
    currency: 'INR',
    orderId: 'ORD-T2-TEST',
    payerVpa: 'success@paylite',
    fastProofMode: true,
  });
  assert.equal(mismatch.httpStatus, 422);

  const newKeySameOrder = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't3-key-2',
    amountPaise: 50000,
    currency: 'INR',
    orderId: 'ORD-T2-TEST',
    payerVpa: 'success@paylite',
    fastProofMode: true,
  });
  assert.equal(newKeySameOrder.httpStatus, 409);
  assert.equal(engine.bank.countDebitsForReference(String(first.body.id)), 1);
});

test('T4 & T5: silent@paylite and lost@paylite recover via worker with 1 debit', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });

  const silentRes = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't4-key',
    amountPaise: 85000,
    currency: 'INR',
    orderId: 'ORD-T4-TEST',
    payerVpa: 'silent@paylite',
    fastProofMode: true,
  });
  const silentId = String(silentRes.body.id);
  assert.equal(silentRes.body.status, 'PENDING');
  await engine.manualStatusCheck(DEMO_MERCHANT_ID, silentId);
  assert.equal(engine.getPaymentDetail(DEMO_MERCHANT_ID, silentId)?.payment.status, 'SUCCEEDED');
  assert.equal(engine.bank.countDebitsForReference(silentId), 1);

  const lostRes = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't5-key',
    amountPaise: 95000,
    currency: 'INR',
    orderId: 'ORD-T5-TEST',
    payerVpa: 'lost@paylite',
    fastProofMode: true,
  });
  const lostId = String(lostRes.body.id);
  assert.equal(lostRes.body.status, 'PENDING');
  await engine.manualStatusCheck(DEMO_MERCHANT_ID, lostId);
  assert.equal(engine.getPaymentDetail(DEMO_MERCHANT_ID, lostId)?.payment.status, 'SUCCEEDED');
  assert.equal(engine.bank.countDebitsForReference(lostId), 1);
  assert.equal(engine.bank.countDebitRequestsForReference(lostId), 1);
});

test('T6, T7, T8: bad/stale signature 401; duplicate webhook ignored; contradiction flagged', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const created = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't6-key',
    amountPaise: 70000,
    currency: 'INR',
    orderId: 'ORD-T6-TEST',
    payerVpa: 'slow@paylite',
    fastProofMode: true,
  });
  const paymentId = String(created.body.id);
  const nowTs = String(Math.floor(Date.now() / 1000));
  const staleTs = String(Math.floor(Date.now() / 1000) - 600);
  const body = JSON.stringify({
    eventId: 'evt_t7_same',
    reference: paymentId,
    outcome: 'APPROVED',
    amountPaise: 70000,
    merchantId: DEMO_MERCHANT_ID,
  });

  // T6: bad & stale signatures rejected
  assert.equal(
    engine.receiveWebhook({ rawBody: body, timestampHeader: nowTs, signatureHeader: 'bad' }).httpStatus,
    401,
  );
  assert.equal(
    engine.receiveWebhook({
      rawBody: body,
      timestampHeader: staleTs,
      signatureHeader: signWebhookBody(body, staleTs, engine.webhookSecret),
    }).httpStatus,
    401,
  );
  assert.equal(engine.getPaymentDetail(DEMO_MERCHANT_ID, paymentId)?.payment.status, 'PENDING');

  // T7: same webhook 5 times -> 1 applied, 4 duplicate
  const disps: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = engine.receiveWebhook({
      rawBody: body,
      timestampHeader: nowTs,
      signatureHeader: signWebhookBody(body, nowTs, engine.webhookSecret),
    });
    assert.equal(r.httpStatus, 200);
    disps.push(String(r.body.disposition));
  }
  assert.equal(disps[0], 'APPLIED');
  assert.deepEqual(disps.slice(1), ['DUPLICATE', 'DUPLICATE', 'DUPLICATE', 'DUPLICATE']);

  // T8: contradictory DECLINED webhook preserves SUCCEEDED and flags review
  const flipBody = JSON.stringify({
    eventId: 'evt_t8_flip',
    reference: paymentId,
    outcome: 'DECLINED',
    amountPaise: 70000,
    merchantId: DEMO_MERCHANT_ID,
  });
  const flipRes = engine.receiveWebhook({
    rawBody: flipBody,
    timestampHeader: nowTs,
    signatureHeader: signWebhookBody(flipBody, nowTs, engine.webhookSecret),
  });
  assert.equal(flipRes.body.disposition, 'CONTRADICTION');
  const detail = engine.getPaymentDetail(DEMO_MERCHANT_ID, paymentId)!;
  assert.equal(detail.payment.status, 'SUCCEEDED');
  assert.equal(detail.payment.needsReview, true);
});

test('T12: merchant isolation prevents reading or closing another merchant payment', () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const other = engine.createMerchant({
    businessName: 'Other Store',
    email: 'other@store.in',
    password: 'password123',
  });
  assert.equal(other.ok, true);
  if (!other.ok) return;

  assert.equal(engine.getPaymentDetail(other.merchant.id, 'pay_9f82a1c4e710'), null);
  assert.equal(engine.closeReviewCase(other.merchant.id, 'pay_6e52f1b9d203', 'Attempt', 'Hacker'), null);
});

test('checkout theme settings validate hex, persist per merchant, and isolate checkout links', () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  assert.equal(engine.getCheckoutTheme(DEMO_MERCHANT_ID).accentColor, '#3D52A0');

  const invalid = engine.updateCheckoutTheme(DEMO_MERCHANT_ID, 'not-a-color');
  assert.equal(invalid.ok, false);

  const updated = engine.updateCheckoutTheme(DEMO_MERCHANT_ID, '#0f766e');
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  assert.equal(updated.theme.accentColor, '#0F766E');

  const checkout = engine.getCheckoutView('lnk_84c1a9f2');
  assert.ok(checkout);
  assert.equal(checkout.accentColor, '#0F766E');

  const other = engine.createMerchant({
    businessName: 'Chai Corner',
    email: 'chai@corner.in',
    password: 'password123',
  });
  assert.equal(other.ok, true);
  if (!other.ok) return;
  assert.equal(engine.getCheckoutTheme(other.merchant.id).accentColor, '#3D52A0');
});

