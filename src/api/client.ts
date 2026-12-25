import type {
  ApiKeySummary,
  CheckoutView,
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
  WebhookEventLog,
} from '../core/types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
    ...options,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(data.error || data.detail || data.title || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getSession: () => request<SessionInfo>('/api/console/session'),
  login: (email: string, password: string) =>
    request<SessionInfo>('/api/console/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  demoLogin: () => request<SessionInfo>('/api/console/demo-login', { method: 'POST' }),
  signup: (businessName: string, email: string, password: string) =>
    request<{ merchant: SessionInfo['merchant']; userName: string; rawApiKey: string; csrfToken: string }>(
      '/api/console/signup',
      {
        method: 'POST',
        body: JSON.stringify({ businessName, email, password }),
      },
    ),
  logout: () => request<{ ok: boolean }>('/api/console/logout', { method: 'POST' }),

  getOverview: () => request<OverviewMetrics>('/api/console/overview'),
  listPayments: (params?: { status?: string; search?: string; range?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    if (params?.range) qs.set('range', params.range);
    const q = qs.toString();
    return request<{ payments: Payment[] }>(`/api/console/payments${q ? `?${q}` : ''}`);
  },
  getPaymentDetail: (id: string) => request<PaymentDetailResponse>(`/api/console/payments/${encodeURIComponent(id)}`),
  checkPaymentStatus: (id: string) =>
    request<PaymentDetailResponse>(`/api/console/payments/${encodeURIComponent(id)}/check-status`, {
      method: 'POST',
    }),

  listLinks: () => request<{ links: PaymentLink[] }>('/api/console/links'),
  createLink: (input: { orderId: string; amountPaise: number; expiresHours: number; note?: string }) =>
    request<{ link: PaymentLink }>('/api/console/links', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getReviewQueue: () =>
    request<{
      openCases: ReviewCase[];
      resolvedActions: Array<ReviewAction & { orderId: string; status: Payment['status'] }>;
    }>('/api/console/review-queue'),
  closeReviewCase: (paymentId: string, note: string) =>
    request<{
      payment: Payment;
      openCases: ReviewCase[];
      resolvedActions: Array<ReviewAction & { orderId: string; status: Payment['status'] }>;
    }>(`/api/console/review-queue/${encodeURIComponent(paymentId)}/close`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),

  listApiKeys: () => request<{ keys: ApiKeySummary[] }>('/api/console/api-keys'),
  createApiKey: () => request<{ key: ApiKeySummary; rawKey: string }>('/api/console/api-keys', { method: 'POST' }),
  revokeApiKey: (keyId: string) =>
    request<{ key: ApiKeySummary }>(`/api/console/api-keys/${encodeURIComponent(keyId)}`, { method: 'DELETE' }),

  listWebhooks: () => request<{ webhooks: WebhookEventLog[] }>('/api/console/webhooks'),
  testBadWebhookSignature: () =>
    request<{ rejectedStatus: number; body: Record<string, unknown> }>('/api/demo/webhooks/bad-signature-test', {
      method: 'POST',
    }),

  getSimulatorConfig: () => request<SimulatorConfig>('/api/demo/simulator'),
  updateSimulatorConfig: (config: Partial<SimulatorConfig>) =>
    request<SimulatorConfig>('/api/demo/simulator', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
  resetSimulatorConfig: () => request<SimulatorConfig>('/api/demo/simulator/reset', { method: 'POST' }),

  runProofScenario: (scenarioId: ProofScenarioId) =>
    request<ProofResult>(`/api/demo/proof/${scenarioId}`, { method: 'POST' }),

  getCheckout: (token: string) => request<CheckoutView>(`/api/checkout/${encodeURIComponent(token)}`),
  payCheckout: (token: string, payerVpa: string) =>
    request<{ view: CheckoutView; replayed: boolean }>(`/api/checkout/${encodeURIComponent(token)}/pay`, {
      method: 'POST',
      body: JSON.stringify({ payerVpa }),
    }),
  retryCheckout: (token: string) =>
    request<{ view: CheckoutView }>(`/api/checkout/${encodeURIComponent(token)}/retry`, {
      method: 'POST',
    }),
};
