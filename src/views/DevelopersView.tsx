import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, ShieldAlert, X, XCircle } from 'lucide-react';
import { api } from '../api/client';
import type { ApiKeySummary, WebhookEventLog } from '../core/types';
import { CopyButton } from '../components/CopyButton';

type DevTab = 'keys' | 'quickstart' | 'webhooks';

export function DevelopersView({ isDemo = false }: { isDemo?: boolean }) {
  const [tab, setTab] = useState<DevTab>('keys');
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookEventLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newRawKey, setNewRawKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [testingBadSig, setTestingBadSig] = useState(false);
  const [badSigBanner, setBadSigBanner] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [kRes, wRes] = await Promise.all([api.listApiKeys(), api.listWebhooks()]);
      setKeys(kRes.keys);
      setWebhooks(wRes.webhooks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load developer settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateKey = async () => {
    setCreating(true);
    setError(null);
    try {
      const res = await api.createApiKey();
      setKeys((prev) => [res.key, ...prev]);
      setNewRawKey(res.rawKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create API key.');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (keyId: string) => {
    setError(null);
    try {
      const res = await api.revokeApiKey(keyId);
      setKeys((prev) => prev.map((k) => (k.id === keyId ? res.key : k)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke API key.');
    }
  };

  const handleTestBadSignature = async () => {
    setTestingBadSig(true);
    setBadSigBanner(null);
    setError(null);
    try {
      const res = await api.testBadWebhookSignature();
      setBadSigBanner(`Rejected with HTTP ${res.rejectedStatus} (${String(res.body.reason || 'BAD_SIGNATURE')}). Payment status untouched.`);
      const wRes = await api.listWebhooks();
      setWebhooks(wRes.webhooks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run invalid signature test.');
    } finally {
      setTestingBadSig(false);
    }
  };

  const curlSnippet = `curl -X POST ${window.location.origin}/api/payments \\
  -H "X-API-Key: sk_test_YOUR_KEY" \\
  -H "Idempotency-Key: ORD-1042-attempt-1" \\
  -H "Content-Type: application/json" \\
  -d '{"amountPaise": 49900, "currency": "INR", "orderId": "ORD-1042", "payerVpa": "success@paylite"}'`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-[28px] font-bold tracking-tight text-[#0F172A] leading-tight">
          Developers
        </h1>
        <button
          type="button"
          disabled={creating}
          onClick={() => void handleCreateKey()}
          className="paylite-btn-primary rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap self-start sm:self-auto cursor-pointer"
        >
          {creating ? 'Creating…' : 'Create key'}
        </button>
      </div>

      {/* Tabs */}
      {error && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 flex items-center justify-between gap-3 text-xs font-medium text-[#B91C1C]" role="alert">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-md border border-[#FECACA] bg-white px-2.5 py-1 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" />
            Reload
          </button>
        </div>
      )}

      <div className="flex items-center gap-6 border-b border-[#DDE3F0]" role="tablist" aria-label="Developer sections">
        {(
          [
            { id: 'keys', label: 'API keys' },
            { id: 'quickstart', label: 'Quickstart' },
            { id: 'webhooks', label: 'Webhook log' },
          ] as Array<{ id: DevTab; label: string }>
        ).map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? 'border-[#3D52A0] text-[#0F172A] font-semibold'
                  : 'border-transparent text-[#64748B] hover:text-[#0F172A]'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* API Keys Tab */}
      {tab === 'keys' && (
        <div className="paylite-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#EDE8F5]/75 border-b border-[#DDE3F0] text-xs font-medium text-[#475569]">
                  <th className="py-3 pl-5 pr-3">Key prefix</th>
                  <th className="py-3 px-3">Created date</th>
                  <th className="py-3 pl-3 pr-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEDF5] text-sm">
                {loading && keys.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="p-6 text-center text-xs text-[#64748B]">
                      Loading API keys…
                    </td>
                  </tr>
                ) : keys.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="p-8 text-center text-xs text-[#64748B]">
                      No API keys yet. Click Create key above to generate your first test key.
                    </td>
                  </tr>
                ) : (
                  keys.map((k) => (
                    <tr key={k.id}>
                      <td className="py-3.5 pl-5 pr-3 font-mono text-[13px] text-[#0F172A] whitespace-nowrap">
                        {k.prefix}
                        {k.revokedAt && (
                          <span className="ml-2.5 inline-flex items-center rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2 py-0.5 font-sans text-[11px] font-medium text-[#B91C1C]">
                            Revoked
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-sm text-[#475569] money-tabular whitespace-nowrap">
                        {new Date(k.createdAt).toLocaleDateString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </td>
                      <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                        {k.revokedAt ? (
                          <span className="text-xs text-[#94A3B8]">Inactive</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleRevoke(k.id)}
                            className="rounded-lg border border-[#E5E7EB] bg-white px-3 py-1.5 text-xs font-semibold text-[#B91C1C] hover:bg-[#FEF2F2] hover:border-[#FECACA] transition-colors cursor-pointer"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Quickstart Tab */}
      {tab === 'quickstart' && (
        <div className="space-y-5">
          <div className="paylite-card p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">Create an idempotent payment</h2>
                <p className="mt-0.5 text-xs text-[#64748B]">
                  Send whole paise (<code className="font-mono">amountPaise</code>) with both <code className="font-mono">X-API-Key</code> and <code className="font-mono">Idempotency-Key</code>.
                </p>
              </div>
              <CopyButton value={curlSnippet} label="Copy curl" />
            </div>
            <pre className="overflow-x-auto rounded-xl bg-[#0F172A] p-4 font-mono text-xs text-[#E2E8F0] leading-relaxed">
              {curlSnippet}
            </pre>
          </div>

          <div className="paylite-card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E5E8F2]">
              <h3 className="text-sm font-semibold text-[#0F172A]">Response status codes</h3>
            </div>
            <table className="w-full text-left text-sm border-collapse">
              <tbody className="divide-y divide-[#EAEDF5]">
                {[
                  ['201', 'New payment created. Body carries current status.'],
                  ['200', 'Same key and body. Replays original with Idempotent-Replayed: true.'],
                  ['400', 'Missing key, decimal paise, or amount outside ₹1.00 to ₹1,00,000.00.'],
                  ['401', 'Invalid or revoked API key.'],
                  ['404', 'No such payment, or belongs to another merchant.'],
                  ['409', 'Order already has a live or successful payment.'],
                  ['422', 'Same idempotency key reused with a different body.'],
                ].map(([code, desc]) => (
                  <tr key={code}>
                    <td className="py-3 pl-5 pr-4 font-mono text-xs font-semibold text-[#3D52A0] w-20">{code}</td>
                    <td className="py-3 pr-5 text-[#334155] text-xs">{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Webhook Log Tab */}
      {tab === 'webhooks' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-[#475569]">
              Every callback is verified using constant-time HMAC-SHA256 over <code className="font-mono">timestamp + "." + rawBody</code> within a 5-minute window.
            </p>
            {isDemo && (
              <button
                type="button"
                disabled={testingBadSig}
                onClick={() => void handleTestBadSignature()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F4F2FA] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShieldAlert className="h-3.5 w-3.5 text-[#B91C1C]" />
                {testingBadSig ? 'Sending…' : 'Send invalid signature test'}
              </button>
            )}
          </div>

          {badSigBanner && (
            <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-xs font-medium text-[#B91C1C]">
              {badSigBanner}
            </div>
          )}

          <div className="paylite-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#EDE8F5]/75 border-b border-[#DDE3F0] text-xs font-medium text-[#475569]">
                    <th className="py-3 pl-5 pr-3">Event ID</th>
                    <th className="py-3 px-3">Payment ID</th>
                    <th className="py-3 px-3">Signature</th>
                    <th className="py-3 px-3">Result</th>
                    <th className="py-3 pl-3 pr-5 text-right">Received</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAEDF5] text-xs">
                  {loading && webhooks.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-xs text-[#64748B]">
                        Loading webhook events…
                      </td>
                    </tr>
                  ) : webhooks.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-8 text-center text-xs text-[#64748B]">
                        No webhook deliveries recorded yet.
                      </td>
                    </tr>
                  ) : (
                    webhooks.map((w) => (
                    <tr key={w.eventId}>
                      <td className="py-3 pl-5 pr-3 font-mono text-[#0F172A] whitespace-nowrap">{w.eventId}</td>
                      <td className="py-3 px-3 font-mono text-[#475569] whitespace-nowrap">{w.paymentId ? w.paymentId.slice(0, 12) : '—'}</td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {w.signatureStatus === 'VERIFIED' ? (
                          <span className="inline-flex items-center gap-1 font-medium text-[#15803D]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Verified
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-medium text-[#B91C1C]">
                            <XCircle className="h-3.5 w-3.5" />
                            Rejected
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 font-medium text-[#334155] whitespace-nowrap">
                        {w.disposition.replaceAll('_', ' ')}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right text-[#64748B] money-tabular whitespace-nowrap">
                        {new Date(w.receivedAt).toLocaleTimeString('en-IN')}
                      </td>
                    </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* One-time API Key Dialog */}
      {newRawKey && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/40 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-key-title"
        >
          <div className="paylite-card w-full max-w-md p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="new-key-title" className="text-lg font-bold text-[#0F172A]">
                  New test API key
                </h2>
                <p className="mt-1 text-xs text-[#475569]">
                  Copy this key now. We store only its SHA-256 hash and will not show it again.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNewRawKey(null)}
                aria-label="Close dialog"
                className="rounded-lg p-1 text-[#64748B] hover:bg-[#F4F2FA] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl bg-[#EDE8F5]/80 border border-[#DFDAEC] p-3.5 font-mono text-xs text-[#0F172A] break-all">
              {newRawKey}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <CopyButton value={newRawKey} label="Copy key" />
              <button
                type="button"
                onClick={() => setNewRawKey(null)}
                className="paylite-btn-primary rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                I have saved it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
