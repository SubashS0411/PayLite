import type {
  ApiKeySummary,
  CheckoutThemeSettings,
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

export const IS_MOCK_MODE = import.meta.env.VITE_API_MODE === 'mock';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

let cachedCsrfToken = '';

function isConsoleMutation(url: string, method: string): boolean {
  const upper = method.toUpperCase();
  if (upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS') return false;
  return (
    url.startsWith('/api/console/') &&
    url !== '/api/console/login' &&
    url !== '/api/console/demo-login' &&
    url !== '/api/console/signup'
  );
}

async function ensureCsrfToken(): Promise<string> {
  if (cachedCsrfToken) return cachedCsrfToken;
  try {
    const res = await fetch(apiUrl('/api/console/session'), { credentials: 'same-origin' });
    if (res.ok) {
      const data = (await res.json()) as Partial<SessionInfo>;
      if (data.csrfToken) cachedCsrfToken = data.csrfToken;
    }
  } catch {
    // Let the subsequent request surface the network/auth error
  }
  return cachedCsrfToken;
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const method = (options?.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (isConsoleMutation(url, method)) {
    const token = await ensureCsrfToken();
    if (token) {
      headers['X-CSRF-Token'] = token;
    }
  }

  const res = await fetch(apiUrl(url), {
    credentials: 'same-origin',
    ...options,
    headers,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
      }
      throw new Error('Server returned an unexpected non-JSON response.');
    }
  }
  if (!res.ok) {
    const msg =
      (typeof data.error === 'string' && data.error) ||
      (typeof data.detail === 'string' && data.detail) ||
      (typeof data.title === 'string' && data.title) ||
      `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

const realApi = {
  getSession: async () => {
    const data = await request<SessionInfo>('/api/console/session');
    cachedCsrfToken = data.csrfToken || '';
    return data;
  },
  login: async (email: string, password: string) => {
    const data = await request<SessionInfo>('/api/console/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    cachedCsrfToken = data.csrfToken || '';
    return data;
  },
  demoLogin: async () => {
    const data = await request<SessionInfo>('/api/console/demo-login', { method: 'POST' });
    cachedCsrfToken = data.csrfToken || '';
    return data;
  },
  signup: async (businessName: string, email: string, password: string) => {
    const data = await request<{
      merchant: SessionInfo['merchant'];
      userName: string;
      rawApiKey: string;
      csrfToken: string;
    }>('/api/console/signup', {
      method: 'POST',
      body: JSON.stringify({ businessName, email, password }),
    });
    cachedCsrfToken = data.csrfToken || '';
    return data;
  },
  logout: async () => {
    const data = await request<{ ok: boolean }>('/api/console/logout', { method: 'POST' });
    cachedCsrfToken = '';
    return data;
  },

  getOverview: () => request<OverviewMetrics>('/api/console/overview'),
  listPayments: (params?: { status?: string; search?: string; range?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.search) qs.set('search', params.search);
    if (params?.range) qs.set('range', params.range);
    const q = qs.toString();
    return request<{ payments: Payment[] }>(`/api/console/payments${q ? `?${q}` : ''}`);
  },
  exportReconciliationCsv: async (params?: { status?: string; search?: string; range?: string }): Promise<string> => {
    const qs = new URLSearchParams();
    if (params?.status && params.status !== 'ALL') qs.set('status', params.status);
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    if (params?.range && params.range !== 'all') qs.set('range', params.range);
    const q = qs.toString();
    const res = await fetch(apiUrl(`/api/console/payments/export.csv${q ? `?${q}` : ''}`), {
      credentials: 'same-origin',
    });
    if (!res.ok) {
      throw new Error(`Could not export CSV (${res.status})`);
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/);
    const filename = match ? match[1] : 'paylite-reconciliation.csv';
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return filename;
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
  getSettings: () =>
    request<{ merchant: SessionInfo['merchant']; theme: CheckoutThemeSettings }>('/api/console/settings'),
  updateCheckoutTheme: (accentColor: string) =>
    request<{ theme: CheckoutThemeSettings }>('/api/console/settings/theme', {
      method: 'PUT',
      body: JSON.stringify({ accentColor }),
    }),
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

export type PayLiteApi = typeof realApi;

let mockLoader: Promise<PayLiteApi> | null = null;
function loadMockApi(): Promise<PayLiteApi> {
  mockLoader ??= import('./mockClient').then((m) => m.mockApi);
  return mockLoader;
}

export const api: PayLiteApi = IS_MOCK_MODE
  ? {
      getSession: async () => (await loadMockApi()).getSession(),
      login: async (email, password) => (await loadMockApi()).login(email, password),
      demoLogin: async () => (await loadMockApi()).demoLogin(),
      signup: async (businessName, email, password) => (await loadMockApi()).signup(businessName, email, password),
      logout: async () => (await loadMockApi()).logout(),
      getOverview: async () => (await loadMockApi()).getOverview(),
      listPayments: async (params) => (await loadMockApi()).listPayments(params),
      exportReconciliationCsv: async (params) => (await loadMockApi()).exportReconciliationCsv(params),
      getPaymentDetail: async (id) => (await loadMockApi()).getPaymentDetail(id),
      checkPaymentStatus: async (id) => (await loadMockApi()).checkPaymentStatus(id),
      listLinks: async () => (await loadMockApi()).listLinks(),
      createLink: async (input) => (await loadMockApi()).createLink(input),
      getReviewQueue: async () => (await loadMockApi()).getReviewQueue(),
      closeReviewCase: async (paymentId, note) => (await loadMockApi()).closeReviewCase(paymentId, note),
      listApiKeys: async () => (await loadMockApi()).listApiKeys(),
      createApiKey: async () => (await loadMockApi()).createApiKey(),
      revokeApiKey: async (keyId) => (await loadMockApi()).revokeApiKey(keyId),
      listWebhooks: async () => (await loadMockApi()).listWebhooks(),
      getSettings: async () => (await loadMockApi()).getSettings(),
      updateCheckoutTheme: async (accentColor) => (await loadMockApi()).updateCheckoutTheme(accentColor),
      testBadWebhookSignature: async () => (await loadMockApi()).testBadWebhookSignature(),
      getSimulatorConfig: async () => (await loadMockApi()).getSimulatorConfig(),
      updateSimulatorConfig: async (config) => (await loadMockApi()).updateSimulatorConfig(config),
      resetSimulatorConfig: async () => (await loadMockApi()).resetSimulatorConfig(),
      runProofScenario: async (scenarioId) => (await loadMockApi()).runProofScenario(scenarioId),
      getCheckout: async (token) => (await loadMockApi()).getCheckout(token),
      payCheckout: async (token, payerVpa) => (await loadMockApi()).payCheckout(token, payerVpa),
      retryCheckout: async (token) => (await loadMockApi()).retryCheckout(token),
    }
  : realApi;
