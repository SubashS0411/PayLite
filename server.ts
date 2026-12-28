import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { DEMO_MERCHANT_ID, PayLiteEngine } from './server/engine.ts';
import { buildCsvFilename, buildReconciliationCsv } from './src/core/csv.ts';
import { maskPayerVpa } from './src/core/validation.ts';
import type { ProofScenarioId, SimulatorConfig } from './src/core/types.ts';

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const IS_DEMO_PROFILE = (process.env.PAYLITE_PROFILE || 'demo').toLowerCase() === 'demo';
const SESSION_COOKIE = 'paylite_session';
const LOGGED_OUT_COOKIE = 'paylite_logged_out';
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const RATE_LIMIT_BURST = 250;
const RATE_LIMIT_REFILL_PER_SEC = 50;

const apiKeyBuckets = new Map<string, { tokens: number; lastMs: number }>();

function consumeApiKeyToken(apiKeyHash: string): boolean {
  const now = Date.now();
  const bucket = apiKeyBuckets.get(apiKeyHash) ?? { tokens: RATE_LIMIT_BURST, lastMs: now };
  const elapsedSec = Math.max(0, (now - bucket.lastMs) / 1000);
  bucket.tokens = Math.min(RATE_LIMIT_BURST, bucket.tokens + elapsedSec * RATE_LIMIT_REFILL_PER_SEC);
  bucket.lastMs = now;
  if (bucket.tokens < 1) {
    apiKeyBuckets.set(apiKeyHash, bucket);
    return false;
  }
  bucket.tokens -= 1;
  apiKeyBuckets.set(apiKeyHash, bucket);
  return true;
}

function logStructured(event: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}

function sendProblem(
  res: Response,
  status: number,
  body: Record<string, unknown>,
): void {
  res.status(status).type('application/problem+json').json(body);
}

const engine = new PayLiteEngine();
engine.startWorker();

const app = express();
app.disable('x-powered-by');

// Parse cookies safely without crashing on malformed encodings
function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function signSessionToken(merchantId: string): string {
  const payload = `${merchantId}.${Date.now()}`;
  const sig = crypto.createHmac('sha256', engine.sessionSecret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string | undefined): string | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [merchantId, tsStr, providedSig] = parts;
  if (!/^\d+$/.test(tsStr)) return null;
  const issuedAt = Number(tsStr);
  if (!Number.isSafeInteger(issuedAt) || Date.now() - issuedAt > SESSION_MAX_AGE_MS || issuedAt - Date.now() > 60_000) {
    return null;
  }
  const payload = `${merchantId}.${tsStr}`;
  const expectedSig = crypto.createHmac('sha256', engine.sessionSecret).update(payload).digest('hex');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (!engine.getMerchant(merchantId)) return null;
  return merchantId;
}

function getCsrfToken(merchantId: string): string {
  return crypto.createHmac('sha256', engine.sessionSecret).update(`csrf:${merchantId}`).digest('hex').slice(0, 24);
}

function verifyCsrfToken(merchantId: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const expected = getCsrfToken(merchantId);
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isSecureRequest(req: Request): boolean {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function setSessionCookie(res: Response, merchantId: string, req?: Request): void {
  const secureFlag = req && isSecureRequest(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `${SESSION_COOKIE}=${encodeURIComponent(signSessionToken(merchantId))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${secureFlag}`,
    `${LOGGED_OUT_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`,
  ]);
}

function clearSessionCookie(res: Response, req?: Request): void {
  const secureFlag = req && isSecureRequest(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', [
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`,
    `${LOGGED_OUT_COOKIE}=1; Path=/; SameSite=Lax; Max-Age=604800${secureFlag}`,
  ]);
}

function resolveConsoleMerchantId(req: Request, res: Response, autoDemo = true): string | null {
  const cookies = parseCookies(req);
  const fromCookie = verifySessionToken(cookies[SESSION_COOKIE]);
  if (fromCookie) return fromCookie;
  if (autoDemo && IS_DEMO_PROFILE && cookies[LOGGED_OUT_COOKIE] !== '1') {
    setSessionCookie(res, DEMO_MERCHANT_ID, req);
    return DEMO_MERCHANT_ID;
  }
  return null;
}

function getRequestOrigin(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

// Raw body capture for HMAC webhook signature verification BEFORE JSON parsing
app.post(
  '/api/webhooks/bank',
  express.raw({ type: '*/*', limit: '256kb' }),
  (req: Request, res: Response) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body ?? '');
    const timestampHeader = String(req.headers['x-bank-timestamp'] ?? '');
    const signatureHeader = String(req.headers['x-bank-signature'] ?? '');
    const out = engine.receiveWebhook({ rawBody, timestampHeader, signatureHeader });
    res.status(out.httpStatus).json(out.body);
  },
);

app.use(
  express.json({
    limit: '512kb',
    verify: (req: Request & { rawJsonBody?: string }, _res: Response, buf: Buffer) => {
      req.rawJsonBody = buf.toString('utf8');
    },
  }),
);

// Return RFC 7807 problem+json for malformed JSON bodies
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
    sendProblem(res, 400, {
      type: 'https://paylite.test/errors/malformed-json',
      title: 'Malformed JSON body',
      status: 400,
      detail: 'Request body must be valid JSON.',
    });
    return;
  }
  next(err);
});

// Health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, mode: IS_DEMO_PROFILE ? 'demo' : 'prod', currency: 'INR' });
});

// ---------------- Merchant Server API (/api/payments) ----------------
function requireApiKey(req: Request, res: Response, next: NextFunction): void {
  const apiKey = req.header('X-API-Key');
  const merchant = engine.resolveMerchantByApiKey(apiKey);
  if (!merchant) {
    sendProblem(res, 401, {
      type: 'https://paylite.test/errors/unauthorized',
      title: 'Invalid or revoked API key',
      status: 401,
      detail: 'Provide an active sk_test_... key in the X-API-Key header.',
    });
    return;
  }
  const keyHash = crypto.createHash('sha256').update(apiKey!.trim()).digest('hex');
  if (!consumeApiKeyToken(keyHash)) {
    sendProblem(res, 429, {
      type: 'https://paylite.test/errors/rate-limited',
      title: 'Too many requests',
      status: 429,
      detail: 'Rate limit exceeded for this API key. Retry shortly.',
    });
    return;
  }
  (req as Request & { merchantId: string }).merchantId = merchant.id;
  next();
}

app.post('/api/payments', requireApiKey, async (req: Request & { rawJsonBody?: string }, res: Response) => {
  // Reject JSON decimals/exponents for amountPaise even when mathematically integer (e.g. 100.0)
  if (req.rawJsonBody && /"amountPaise"\s*:\s*-?\d+(?:\.\d+|[eE][+-]?\d+)/.test(req.rawJsonBody)) {
    sendProblem(res, 400, {
      type: 'https://paylite.test/errors/invalid-amount',
      title: 'Invalid payment amount',
      status: 400,
      detail: 'amountPaise must be a whole integer with no decimals.',
    });
    return;
  }
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const idempotencyKey = req.header('Idempotency-Key');
  const result = await engine.createPayment({
    merchantId,
    idempotencyKey,
    amountPaise: req.body?.amountPaise,
    currency: req.body?.currency,
    orderId: req.body?.orderId,
    payerVpa: req.body?.payerVpa,
    note: typeof req.body?.note === 'string' ? req.body.note : undefined,
  });
  if (result.replayed) {
    res.setHeader('Idempotent-Replayed', 'true');
  }
  if (result.httpStatus >= 400) {
    sendProblem(res, result.httpStatus, result.body);
    return;
  }
  logStructured('payment_request', {
    paymentId: result.body.id ?? null,
    merchantId,
    status: result.body.status ?? null,
    httpStatus: result.httpStatus,
    replayed: result.replayed,
    payerVpa: typeof result.body.payerVpa === 'string' ? maskPayerVpa(result.body.payerVpa) : null,
  });
  res.status(result.httpStatus).json(result.body);
});

app.get('/api/payments', requireApiKey, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const payments = engine.listPayments(merchantId, {
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
  });
  res.json({ payments });
});

app.get('/api/payments/:id', requireApiKey, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const detail = engine.getPaymentDetail(merchantId, req.params.id);
  if (!detail) {
    sendProblem(res, 404, {
      type: 'https://paylite.test/errors/not-found',
      title: 'Payment not found',
      status: 404,
      detail: 'No payment exists with this ID for the authenticated merchant.',
    });
    return;
  }
  res.json(detail);
});

// ---------------- Console Session & Auth ----------------
app.get('/api/console/session', (req: Request, res: Response) => {
  const merchantId = resolveConsoleMerchantId(req, res, true);
  if (!merchantId) {
    res.json({
      authenticated: false,
      merchant: null,
      userName: null,
      needsReviewCount: 0,
      isDemo: true,
      csrfToken: '',
    });
    return;
  }
  const m = engine.getMerchant(merchantId)!;
  const needsReviewCount = engine.listReviewCases(merchantId).length;
  res.json({
    authenticated: true,
    merchant: { id: m.id, name: m.name, email: m.email, createdAt: m.createdAt },
    userName: m.userName,
    needsReviewCount,
    isDemo: IS_DEMO_PROFILE,
    csrfToken: getCsrfToken(merchantId),
  });
});

app.post('/api/console/login', (req: Request, res: Response) => {
  const email = typeof req.body?.email === 'string' ? req.body.email : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const merchant = engine.authenticateMerchant(email, password);
  if (!merchant) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  setSessionCookie(res, merchant.id, req);
  res.json({
    authenticated: true,
    merchant: { id: merchant.id, name: merchant.name, email: merchant.email, createdAt: merchant.createdAt },
    userName: merchant.userName,
    needsReviewCount: engine.listReviewCases(merchant.id).length,
    isDemo: IS_DEMO_PROFILE,
    csrfToken: getCsrfToken(merchant.id),
  });
});

app.post('/api/console/demo-login', (req: Request, res: Response) => {
  if (!IS_DEMO_PROFILE) {
    sendProblem(res, 404, { title: 'Not found', status: 404, detail: 'Demo login is disabled outside the demo profile.' });
    return;
  }
  const demo = engine.getDemoMerchant();
  setSessionCookie(res, demo.id, req);
  res.json({
    authenticated: true,
    merchant: { id: demo.id, name: demo.name, email: demo.email, createdAt: demo.createdAt },
    userName: demo.userName,
    needsReviewCount: engine.listReviewCases(demo.id).length,
    isDemo: IS_DEMO_PROFILE,
    csrfToken: getCsrfToken(demo.id),
  });
});

app.post('/api/console/signup', (req: Request, res: Response) => {
  const created = engine.createMerchant({
    businessName: typeof req.body?.businessName === 'string' ? req.body.businessName : '',
    email: typeof req.body?.email === 'string' ? req.body.email : '',
    password: typeof req.body?.password === 'string' ? req.body.password : '',
  });
  if (!created.ok) {
    res.status(created.status).json({ error: created.error });
    return;
  }
  setSessionCookie(res, created.merchant.id, req);
  res.status(201).json({
    merchant: {
      id: created.merchant.id,
      name: created.merchant.name,
      email: created.merchant.email,
      createdAt: created.merchant.createdAt,
    },
    userName: created.merchant.userName,
    rawApiKey: created.rawApiKey,
    csrfToken: getCsrfToken(created.merchant.id),
  });
});

app.post('/api/console/logout', (req: Request, res: Response) => {
  const cookies = parseCookies(req);
  const merchantId = verifySessionToken(cookies[SESSION_COOKIE]);
  if (merchantId && !verifyCsrfToken(merchantId, req.header('X-CSRF-Token'))) {
    sendProblem(res, 403, {
      type: 'https://paylite.test/errors/csrf-invalid',
      title: 'Invalid CSRF token',
      status: 403,
      detail: 'Missing or invalid X-CSRF-Token header.',
    });
    return;
  }
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

function requireConsoleSession(req: Request, res: Response, next: NextFunction): void {
  const merchantId = resolveConsoleMerchantId(req, res, true);
  if (!merchantId) {
    res.status(401).json({ error: 'Please sign in to continue.' });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    if (!verifyCsrfToken(merchantId, req.header('X-CSRF-Token'))) {
      sendProblem(res, 403, {
        type: 'https://paylite.test/errors/csrf-invalid',
        title: 'Invalid CSRF token',
        status: 403,
        detail: 'Missing or invalid X-CSRF-Token header.',
      });
      return;
    }
  }
  (req as Request & { merchantId: string }).merchantId = merchantId;
  next();
}

// ---------------- Console Data Routes ----------------
app.get('/api/console/overview', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  res.json(engine.getOverviewMetrics(merchantId));
});

app.get('/api/console/payments', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const payments = engine.listPayments(merchantId, {
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    range: typeof req.query.range === 'string' ? req.query.range : undefined,
  });
  res.json({ payments });
});

app.get('/api/console/payments/export.csv', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const rows = engine.getReconciliationRows(merchantId, {
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    range: typeof req.query.range === 'string' ? req.query.range : undefined,
  });
  const csv = buildReconciliationCsv(rows);
  const filename = buildCsvFilename();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(csv);
});

app.get('/api/console/payments/:id', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const detail = engine.getPaymentDetail(merchantId, req.params.id);
  if (!detail) {
    res.status(404).json({ error: 'Payment not found.' });
    return;
  }
  res.json(detail);
});

app.post('/api/console/payments/:id/check-status', requireConsoleSession, async (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const detail = await engine.manualStatusCheck(merchantId, req.params.id);
  if (!detail) {
    res.status(404).json({ error: 'Payment not found.' });
    return;
  }
  res.json(detail);
});

app.get('/api/console/links', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  res.json({ links: engine.listPaymentLinks(merchantId, getRequestOrigin(req)) });
});

app.post('/api/console/links', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const result = engine.createPaymentLink(
    merchantId,
    {
      orderId: typeof req.body?.orderId === 'string' ? req.body.orderId : '',
      amountPaise: req.body?.amountPaise,
      expiresHours: Number(req.body?.expiresHours ?? 24),
      note: typeof req.body?.note === 'string' ? req.body.note : undefined,
    },
    getRequestOrigin(req),
  );
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.status(201).json({ link: result.link });
});

app.get('/api/console/review-queue', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  res.json({
    openCases: engine.listReviewCases(merchantId),
    resolvedActions: engine.listResolvedReviewActions(merchantId),
  });
});

app.post('/api/console/review-queue/:paymentId/close', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const m = engine.getMerchant(merchantId)!;
  const note = typeof req.body?.note === 'string' ? req.body.note : '';
  if (!note.trim()) {
    res.status(400).json({ error: 'Enter a resolution note before closing the case.' });
    return;
  }
  const updated = engine.closeReviewCase(merchantId, req.params.paymentId, note, m.userName);
  if (!updated) {
    res.status(404).json({ error: 'Review case not found.' });
    return;
  }
  res.json({
    payment: updated,
    openCases: engine.listReviewCases(merchantId),
    resolvedActions: engine.listResolvedReviewActions(merchantId),
  });
});

app.get('/api/console/api-keys', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  res.json({ keys: engine.listApiKeys(merchantId) });
});

app.post('/api/console/api-keys', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const created = engine.createApiKey(merchantId);
  res.status(201).json({ key: created.summary, rawKey: created.rawKey });
});

app.delete('/api/console/api-keys/:keyId', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const revoked = engine.revokeApiKey(merchantId, req.params.keyId);
  if (!revoked) {
    res.status(404).json({ error: 'API key not found.' });
    return;
  }
  res.json({ key: revoked });
});

app.get('/api/console/webhooks', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  res.json({ webhooks: engine.listWebhookLogs(merchantId) });
});

app.get('/api/console/settings', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const merchant = engine.getMerchant(merchantId)!;
  res.json({
    merchant: {
      id: merchant.id,
      name: merchant.name,
      email: merchant.email,
      createdAt: merchant.createdAt,
    },
    theme: engine.getCheckoutTheme(merchantId),
  });
});

app.put('/api/console/settings/theme', requireConsoleSession, (req: Request, res: Response) => {
  const merchantId = (req as Request & { merchantId: string }).merchantId;
  const accentColor = typeof req.body?.accentColor === 'string' ? req.body.accentColor : '';
  const result = engine.updateCheckoutTheme(merchantId, accentColor);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ theme: result.theme });
});

// ---------------- Hosted Checkout (Public Customer Endpoints) ----------------
app.get('/api/checkout/:token', (req: Request, res: Response) => {
  const view = engine.getCheckoutView(req.params.token);
  if (!view) {
    res.status(404).json({ error: 'Payment link not found.' });
    return;
  }
  res.json(view);
});

app.post('/api/checkout/:token/pay', async (req: Request, res: Response) => {
  const payerVpa = typeof req.body?.payerVpa === 'string' ? req.body.payerVpa : '';
  const result = await engine.payCheckoutLink(req.params.token, payerVpa);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  if (result.replayed) {
    res.setHeader('Idempotent-Replayed', 'true');
  }
  res.json({ view: result.view, replayed: result.replayed });
});

app.post('/api/checkout/:token/retry', (req: Request, res: Response) => {
  const view = engine.retryDeclinedCheckoutLink(req.params.token);
  if (!view) {
    res.status(404).json({ error: 'Payment link not found.' });
    return;
  }
  res.json({ view });
});

// ---------------- Demo Controls (Bank Simulator & Proof Lab) ----------------
app.use('/api/demo', (_req: Request, res: Response, next: NextFunction) => {
  if (!IS_DEMO_PROFILE) {
    sendProblem(res, 404, {
      type: 'https://paylite.test/errors/not-found',
      title: 'Demo endpoint disabled',
      status: 404,
      detail: 'Demo controls are available only when PAYLITE_PROFILE=demo.',
    });
    return;
  }
  next();
});

app.get('/api/demo/simulator', (_req: Request, res: Response) => {
  res.json(engine.getSimulatorConfig());
});

app.put('/api/demo/simulator', (req: Request, res: Response) => {
  try {
    const updated = engine.updateSimulatorConfig(req.body as Partial<SimulatorConfig>);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid simulator config.' });
  }
});

app.post('/api/demo/simulator/reset', (_req: Request, res: Response) => {
  res.json(engine.resetSimulatorConfig());
});

app.post('/api/demo/webhooks/bad-signature-test', (_req: Request, res: Response) => {
  const ts = String(Math.floor(Date.now() / 1000));
  const rawBody = JSON.stringify({
    eventId: `evt_forged_${crypto.randomBytes(3).toString('hex')}`,
    reference: 'pay_9f82a1c4e710',
    outcome: 'DECLINED',
    amountPaise: 49900,
  });
  const result = engine.receiveWebhook({
    rawBody,
    timestampHeader: ts,
    signatureHeader: '0000deadbeefinvalid0000',
  });
  res.json({ rejectedStatus: result.httpStatus, body: result.body });
});

const VALID_SCENARIOS = new Set<ProofScenarioId>([
  'burst_100',
  'silent_bank',
  'lost_request',
  'repeat_webhook',
  'flip_contradiction',
]);

app.post('/api/demo/proof/:scenario', async (req: Request, res: Response) => {
  const scenarioId = req.params.scenario as ProofScenarioId;
  if (!VALID_SCENARIOS.has(scenarioId)) {
    res.status(400).json({ error: 'Unknown proof scenario.' });
    return;
  }
  const result = await engine.runProofScenario(scenarioId, PORT);
  res.json(result);
});

// ---------------- Vite Dev Middleware / Production Static ----------------
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        sendProblem(res, 404, {
          type: 'https://paylite.test/errors/not-found',
          title: 'API endpoint not found',
          status: 404,
          detail: `No route matches ${req.method} ${req.path}.`,
        });
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(503).send('Application build not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PayLite server listening on http://localhost:${PORT}`);
  });
}

void startServer();
