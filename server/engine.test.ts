import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_MERCHANT_ID, PayLiteEngine, verifyWebhookSignature } from './engine.ts';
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

test('declined payments report 0 debits taken at the bank', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const res = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 'declined-debit-count-key',
    amountPaise: 50000,
    currency: 'INR',
    orderId: 'ORD-DEC-001',
    payerVpa: 'decline@paylite',
    fastProofMode: true,
  });
  assert.equal(res.httpStatus, 201);
  assert.equal(res.body.status, 'FAILED');
  assert.equal(engine.bank.countDebitsForReference(String(res.body.id)), 0);
});

test('T3 stress: 100 concurrent different keys for same order create 1 payment and 99x 409', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const results = await Promise.all(
    Array.from({ length: 100 }, (_, i) =>
      engine.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: `t3-concurrent-key-${i}`,
        amountPaise: 49900,
        currency: 'INR',
        orderId: 'ORD-T3-STRESS',
        payerVpa: 'success@paylite',
        fastProofMode: true,
      }),
    ),
  );
  const created = results.filter((r) => r.httpStatus === 201);
  const conflicts = results.filter((r) => r.httpStatus === 409);
  assert.equal(created.length, 1);
  assert.equal(conflicts.length, 99);
  const paymentId = String(created[0].body.id);
  assert.equal(engine.bank.countDebitRequestsForReference(paymentId), 1);
  assert.equal(engine.bank.countDebitsForReference(paymentId), 1);
});

test('verifyWebhookSignature rejects trailing garbage timestamps and non-hex signatures', () => {
  const secret = 'test-secret-value';
  const nowSec = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ eventId: 'evt_1', outcome: 'APPROVED' });
  const validTs = String(nowSec);
  const validSig = signWebhookBody(body, validTs, secret);

  assert.equal(verifyWebhookSignature(body, validTs, validSig, secret).ok, true);
  assert.equal(verifyWebhookSignature(body, validTs, validSig.toUpperCase(), secret).ok, true);

  const garbageTs = verifyWebhookSignature(body, `${validTs}abc`, validSig, secret);
  assert.equal(garbageTs.ok, false);
  if (!garbageTs.ok) assert.equal(garbageTs.reason, 'STALE_TIMESTAMP');

  const nonHexSig = verifyWebhookSignature(body, validTs, 'z'.repeat(64), secret);
  assert.equal(nonHexSig.ok, false);
  if (!nonHexSig.ok) assert.equal(nonHexSig.reason, 'BAD_SIGNATURE');
});

test('receiveWebhook rejects invalid outcome and flags missing or mismatched amountPaise', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const created = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 'wh-strict-key',
    amountPaise: 49900,
    currency: 'INR',
    orderId: 'ORD-WH-STRICT',
    payerVpa: 'silent@paylite',
    fastProofMode: true,
  });
  const paymentId = String(created.body.id);
  const ts = String(Math.floor(Date.now() / 1000));

  const badOutcomeBody = JSON.stringify({
    eventId: 'evt_bad_outcome',
    reference: paymentId,
    outcome: 'BOGUS',
    amountPaise: 49900,
    merchantId: DEMO_MERCHANT_ID,
  });
  const badOutcomeRes = engine.receiveWebhook({
    rawBody: badOutcomeBody,
    timestampHeader: ts,
    signatureHeader: signWebhookBody(badOutcomeBody, ts, engine.webhookSecret),
  });
  assert.equal(badOutcomeRes.httpStatus, 400);

  const missingAmountBody = JSON.stringify({
    eventId: 'evt_missing_amt',
    reference: paymentId,
    outcome: 'APPROVED',
    merchantId: DEMO_MERCHANT_ID,
  });
  const missingAmountRes = engine.receiveWebhook({
    rawBody: missingAmountBody,
    timestampHeader: ts,
    signatureHeader: signWebhookBody(missingAmountBody, ts, engine.webhookSecret),
  });
  assert.equal(missingAmountRes.httpStatus, 200);
  assert.equal(missingAmountRes.body.disposition, 'AMOUNT_MISMATCH');

  const detail = engine.getPaymentDetail(DEMO_MERCHANT_ID, paymentId)!;
  assert.equal(detail.payment.status, 'PENDING');
  assert.equal(detail.payment.needsReview, true);
});

test('Proof Lab repeat_webhook and flip_contradiction do not emit extra background webhooks', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });

  const repeatRes = await engine.runProofScenario('repeat_webhook', 3000);
  assert.equal(repeatRes.passed, true);
  assert.equal(repeatRes.debitsTaken, 1);

  const flipRes = await engine.runProofScenario('flip_contradiction', 3000);
  assert.equal(flipRes.passed, true);
  assert.equal(flipRes.finalStatus, 'SUCCEEDED');
  assert.equal(flipRes.needsReview, true);

  await new Promise((r) => setTimeout(r, 150));
  const repeatDetail = engine.getPaymentDetail(DEMO_MERCHANT_ID, repeatRes.paymentId)!;
  assert.equal(repeatDetail.payment.webhookCount, 5);
  const flipDetail = engine.getPaymentDetail(DEMO_MERCHANT_ID, flipRes.paymentId)!;
  const contradictionEntries = flipDetail.history.filter((h) => h.event === 'CONTRADICTION_FLAGGED');
  assert.equal(contradictionEntries.length, 1);
});

test('two tabs paying one checkout link create 1 payment and 1 debit; retry only allowed after FAILED', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const linkRes = engine.createPaymentLink(DEMO_MERCHANT_ID, {
    orderId: 'ORD-TWOTABS-1',
    amountPaise: 49900,
    expiresHours: 24,
  });
  assert.equal(linkRes.ok, true);
  if (!linkRes.ok) return;

  const [tab1, tab2] = await Promise.all([
    engine.payCheckoutLink(linkRes.link.token, 'success@paylite'),
    engine.payCheckoutLink(linkRes.link.token, 'success@paylite'),
  ]);
  assert.equal(tab1.ok, true);
  assert.equal(tab2.ok, true);
  if (!tab1.ok || !tab2.ok) return;
  assert.equal(tab1.view.payment?.id, tab2.view.payment?.id);
  const paymentId = tab1.view.payment!.id;
  assert.equal(engine.bank.countDebitRequestsForReference(paymentId), 1);
  assert.equal(engine.bank.countDebitsForReference(paymentId), 1);

  // Retry refused on SUCCEEDED payment
  const retrySucceeded = engine.retryDeclinedCheckoutLink(linkRes.link.token);
  assert.equal(retrySucceeded?.state, 'SUCCEEDED');
  assert.equal(retrySucceeded?.attemptNumber, 1);

  // Retry allowed on FAILED payment
  const declinedLink = engine.createPaymentLink(DEMO_MERCHANT_ID, {
    orderId: 'ORD-RETRY-1',
    amountPaise: 30000,
    expiresHours: 24,
  });
  assert.equal(declinedLink.ok, true);
  if (!declinedLink.ok) return;
  const payDeclined = await engine.payCheckoutLink(declinedLink.link.token, 'decline@paylite');
  assert.equal(payDeclined.ok, true);
  if (!payDeclined.ok) return;
  assert.equal(payDeclined.view.state, 'FAILED');
  const retried = engine.retryDeclinedCheckoutLink(declinedLink.link.token);
  assert.equal(retried?.state, 'READY');
  assert.equal(retried?.attemptNumber, 2);
});

test('bank simulator updateConfig rejects NaN, decimals, and sums != 100', () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  assert.throws(() => engine.updateSimulatorConfig({ approvePct: Number.NaN }));
  assert.throws(() => engine.updateSimulatorConfig({ approvePct: 70.5, declinePct: 14.5, timeoutPct: 15 }));
  assert.throws(() => engine.updateSimulatorConfig({ approvePct: 50, declinePct: 20, timeoutPct: 20 }));
  assert.throws(() => engine.updateSimulatorConfig({ responseDelayMs: Number.NaN }));
});

test('retry worker claims stale CREATED payments synchronously without double-calling bank', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const staleOrder = 'ORD-STALE-WORKER';
  const res = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 'stale-created-test-1',
    amountPaise: 25000,
    currency: 'INR',
    orderId: staleOrder,
    payerVpa: 'success@paylite',
    fastProofMode: true,
  });
  // Force a brand-new stale CREATED payment directly via a second merchant's payment link? No, just verify worker tick safely handles concurrent ticks on existing seeded stale CREATED payment ORD-1035
  assert.equal(res.httpStatus, 201);
  const [tick1, tick2] = await Promise.all([engine.runRetryWorkerTick(), engine.runRetryWorkerTick()]);
  assert.equal(tick1 + tick2, 1);
  assert.equal(engine.bank.countDebitRequestsForReference('pay_3c74b9a1f218'), 1);
});

test('T9: webhook arriving before bank response and 200 concurrent races yield exactly 1 transition', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });

  for (let i = 0; i < 200; i++) {
    const orderId = `ORD-T9-${i}`;
    const created = await engine.createPayment({
      merchantId: DEMO_MERCHANT_ID,
      idempotencyKey: `t9-race-${i}`,
      amountPaise: 49900,
      currency: 'INR',
      orderId,
      payerVpa: 'silent@paylite',
      fastProofMode: true,
      suppressAutoWebhook: true,
    });
    const paymentId = String(created.body.id);
    const body = JSON.stringify({
      eventId: `evt_t9_${i}`,
      reference: paymentId,
      outcome: 'APPROVED',
      amountPaise: 49900,
      merchantId: DEMO_MERCHANT_ID,
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signWebhookBody(body, ts, engine.webhookSecret);

    // Race webhook directly against applyBankResult simulating simultaneous bank HTTP response
    await Promise.all([
      Promise.resolve().then(() => engine.receiveWebhook({ rawBody: body, timestampHeader: ts, signatureHeader: sig })),
      Promise.resolve().then(() =>
        engine.applyBankResult({ paymentId, outcome: 'APPROVED', source: 'bank_response' }),
      ),
    ]);

    const detail = engine.getPaymentDetail(DEMO_MERCHANT_ID, paymentId)!;
    assert.equal(detail.payment.status, 'SUCCEEDED');
    assert.equal(detail.payment.needsReview, false);
    const transitionsToSucceeded = detail.history.filter(
      (h) => h.fromStatus === 'PENDING' && h.toStatus === 'SUCCEEDED',
    ).length;
    assert.equal(transitionsToSucceeded, 1);
    assert.equal(engine.bank.countDebitsForReference(paymentId), 1);
  }
});

test('T10: recovers cleanly from every crash point in the PRD crash table', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });

  // Crash 1: After saving CREATED, before PENDING -> worker claims after 30s and sends it
  await assert.rejects(
    () =>
      engine.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: 't10-crash-1',
        amountPaise: 30000,
        currency: 'INR',
        orderId: 'ORD-T10-C1',
        payerVpa: 'success@paylite',
        fastProofMode: true,
        simulateCrash: 'AFTER_CREATED',
      }),
    /SIMULATED_CRASH_AFTER_CREATED/,
  );
  const c1 = engine.listPayments(DEMO_MERCHANT_ID, { search: 'ORD-T10-C1' })[0];
  assert.equal(c1.status, 'CREATED');
  await engine.runRetryWorkerTick();
  assert.equal(engine.getPaymentDetail(DEMO_MERCHANT_ID, c1.id)?.payment.status, 'SUCCEEDED');
  assert.equal(engine.bank.countDebitsForReference(c1.id), 1);

  // Crash 2: After PENDING, before bank call -> worker gets NOT_FOUND, resends same reference
  await assert.rejects(
    () =>
      engine.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: 't10-crash-2',
        amountPaise: 40000,
        currency: 'INR',
        orderId: 'ORD-T10-C2',
        payerVpa: 'success@paylite',
        fastProofMode: true,
        simulateCrash: 'AFTER_PENDING_BEFORE_BANK',
      }),
    /SIMULATED_CRASH_AFTER_PENDING_BEFORE_BANK/,
  );
  const c2 = engine.listPayments(DEMO_MERCHANT_ID, { search: 'ORD-T10-C2' })[0];
  assert.equal(c2.status, 'PENDING');
  assert.equal(engine.bank.countDebitRequestsForReference(c2.id), 0);
  await engine.runRetryWorkerTick();
  assert.equal(engine.getPaymentDetail(DEMO_MERCHANT_ID, c2.id)?.payment.status, 'SUCCEEDED');
  assert.equal(engine.bank.countDebitRequestsForReference(c2.id), 1);
  assert.equal(engine.bank.countDebitsForReference(c2.id), 1);

  // Crash 3: After bank call, before saving result -> worker checks bank and applies APPROVED
  await assert.rejects(
    () =>
      engine.createPayment({
        merchantId: DEMO_MERCHANT_ID,
        idempotencyKey: 't10-crash-3',
        amountPaise: 50000,
        currency: 'INR',
        orderId: 'ORD-T10-C3',
        payerVpa: 'success@paylite',
        fastProofMode: true,
        simulateCrash: 'AFTER_BANK_BEFORE_SAVE',
      }),
    /SIMULATED_CRASH_AFTER_BANK_BEFORE_SAVE/,
  );
  const c3 = engine.listPayments(DEMO_MERCHANT_ID, { search: 'ORD-T10-C3' })[0];
  assert.equal(c3.status, 'PENDING');
  assert.equal(engine.bank.countDebitsForReference(c3.id), 1);
  await engine.runRetryWorkerTick();
  assert.equal(engine.getPaymentDetail(DEMO_MERCHANT_ID, c3.id)?.payment.status, 'SUCCEEDED');
  assert.equal(engine.bank.countDebitRequestsForReference(c3.id), 1);
  assert.equal(engine.bank.countDebitsForReference(c3.id), 1);

  // Crash 4: Webhook redelivery after transient failure commits once and deduplicates retries
  const c4Res = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't10-crash-4',
    amountPaise: 60000,
    currency: 'INR',
    orderId: 'ORD-T10-C4',
    payerVpa: 'silent@paylite',
    fastProofMode: true,
    suppressAutoWebhook: true,
  });
  const c4Id = String(c4Res.body.id);
  const rawBody = JSON.stringify({
    eventId: 'evt_t10_redelivery',
    reference: c4Id,
    outcome: 'APPROVED',
    amountPaise: 60000,
    merchantId: DEMO_MERCHANT_ID,
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = signWebhookBody(rawBody, ts, engine.webhookSecret);
  assert.equal(engine.receiveWebhook({ rawBody, timestampHeader: ts, signatureHeader: sig }).body.disposition, 'APPLIED');
  assert.equal(engine.receiveWebhook({ rawBody, timestampHeader: ts, signatureHeader: sig }).body.disposition, 'DUPLICATE');
});

test('T13: two concurrent workers never check the same due payment twice in one round', async () => {
  const engine = new PayLiteEngine({ skipDisk: true });
  const created = await engine.createPayment({
    merchantId: DEMO_MERCHANT_ID,
    idempotencyKey: 't13-dual-worker',
    amountPaise: 70000,
    currency: 'INR',
    orderId: 'ORD-T13-WORKERS',
    payerVpa: 'silent@paylite',
    fastProofMode: true,
  });
  const paymentId = String(created.body.id);
  // Make the payment immediately due for both workers
  const p = engine.getPaymentDetail(DEMO_MERCHANT_ID, paymentId)!.payment;
  p.nextCheckAt = new Date(Date.now() - 1000).toISOString();

  await Promise.all([engine.runRetryWorkerTick(), engine.runRetryWorkerTick()]);

  const statusChecks = engine.bank.requestLog.filter(
    (entry) => entry.kind === 'STATUS_CHECK' && entry.reference === paymentId,
  ).length;
  assert.equal(statusChecks, 1);
  assert.equal(engine.getPaymentDetail(DEMO_MERCHANT_ID, paymentId)?.payment.status, 'SUCCEEDED');
});


