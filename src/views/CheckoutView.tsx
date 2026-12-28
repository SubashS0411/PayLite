import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Loader2,
  XCircle,
} from 'lucide-react';
import { api } from '../api/client';
import { TEST_PAYER_IDS } from '../core/types';
import type { CheckoutView as CheckoutState } from '../core/types';
import { formatINR } from '../core/money';
import { DEFAULT_CHECKOUT_ACCENT, getAccessibleButtonPalette } from '../core/theme';
import { ShieldMedallion } from '../components/BrandMark';
import { TestModeBanner } from '../components/TestModeBanner';

export function CheckoutView({
  token,
  onDone,
}: {
  token: string;
  onDone: () => void;
}) {
  const [view, setView] = useState<CheckoutState | null>(null);
  const [loading, setLoading] = useState(true);
  const [payerVpa, setPayerVpa] = useState('');
  const [testIdsOpen, setTestIdsOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.getCheckout(token);
      setView(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment link not found.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Live polling with progressive backoff while checking with bank (PENDING)
  useEffect(() => {
    if (view?.state !== 'PENDING') return;
    let cancelled = false;
    let timerId: number | undefined;
    const delays = [1500, 2500, 4000, 6000, 10000];
    let attempt = 0;

    const scheduleNext = () => {
      if (cancelled) return;
      const delay = delays[Math.min(attempt, delays.length - 1)];
      attempt += 1;
      timerId = window.setTimeout(async () => {
        if (cancelled) return;
        try {
          const next = await api.getCheckout(token);
          if (!cancelled) setView(next);
        } catch {
          // Keep polling quietly — a transient network issue is never a payment failure
        } finally {
          if (!cancelled) scheduleNext();
        }
      }, delay);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [view?.state, token]);

  const handlePay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!view || submitting) return;
    setError(null);
    const vpa = payerVpa.trim();
    if (!vpa) {
      setError('Enter your payer ID (for example success@paylite).');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.payCheckout(token, vpa);
      setView(res.view);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit payment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetry = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.retryCheckout(token);
      setView(res.view);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset payment attempt.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveReceipt = () => {
    if (!view || !view.payment) return;
    const lines = [
      'PayLite Test Payment Receipt',
      '----------------------------',
      `Merchant: ${view.merchantName}`,
      `Order ID: ${view.orderId}`,
      `Amount: ${formatINR(view.amountPaise)}`,
      `Status: Succeeded`,
      `Payment ID: ${view.payment.id}`,
      `Payer ID: ${view.payment.payerVpa}`,
      `Date: ${new Date(view.payment.updatedAt).toLocaleString('en-IN')}`,
      '',
      'Test payment: no money moved.',
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `paylite-receipt-${view.orderId}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const theme = getAccessibleButtonPalette(view?.accentColor || DEFAULT_CHECKOUT_ACCENT);
  const accentButtonStyle = {
    background: `linear-gradient(180deg, ${theme.top} 0%, ${theme.bottom} 100%)`,
    borderColor: theme.border,
    color: theme.textColor,
  };

  return (
    <div className="min-h-screen flex flex-col">
      <TestModeBanner />
      <div className="flex-1 flex flex-col items-center justify-center px-4 py-10">
        <div className="w-full max-w-[390px] space-y-6">
          {loading ? (
            <div className="paylite-card p-8 text-center">
              <Loader2 className="mx-auto h-7 w-7 animate-spin" style={{ color: theme.base }} />
              <p className="mt-3 text-sm text-[#475569]">Loading payment details…</p>
            </div>
          ) : !view ? (
            <div className="paylite-card p-8 text-center space-y-3">
              <XCircle className="mx-auto h-8 w-8 text-[#B91C1C]" />
              <h1 className="text-lg font-bold text-[#0F172A]">Link not found</h1>
              <p className="text-sm text-[#475569]">{error || 'This payment link is invalid or removed.'}</p>
              <button
                type="button"
                onClick={onDone}
                className="mt-2 rounded-lg border border-[#D4DBE9] bg-white px-4 py-2 text-sm font-semibold text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
              >
                Back to console
              </button>
            </div>
          ) : (
            <>
              {/* Merchant & Amount Header */}
              <div className="text-center space-y-2">
                <ShieldMedallion accentColor={theme.base} />
                <div className="pt-2 text-base font-bold text-[#0F172A]">{view.merchantName}</div>
                <div className="text-xs text-[#475569]">
                  Order <span className="font-mono font-medium text-[#0F172A]">{view.orderId}</span>
                </div>
                <div className="pt-1 text-[34px] font-extrabold tracking-tight text-[#0F172A] money-tabular leading-none">
                  {formatINR(view.amountPaise)}
                </div>
              </div>

              {/* State 1: READY TO PAY */}
              {view.state === 'READY' && (
                <form onSubmit={handlePay} className="paylite-card p-6 space-y-4">
                  <div>
                    <label htmlFor="checkout-vpa" className="block text-sm font-semibold text-[#0F172A] mb-2">
                      Your payer ID
                    </label>
                    <input
                      id="checkout-vpa"
                      type="text"
                      value={payerVpa}
                      onChange={(e) => {
                        setPayerVpa(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="success@paylite"
                      autoComplete="off"
                      className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#64748B]"
                    />
                  </div>

                  {/* Collapsible Test IDs Helper */}
                  <div className="rounded-lg border border-[#E4E1F0] bg-[#F3F1FA] overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setTestIdsOpen((o) => !o)}
                      aria-expanded={testIdsOpen}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold text-[#334155] hover:bg-[#EDE8F5] cursor-pointer"
                    >
                      {testIdsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      Test IDs
                    </button>
                    {testIdsOpen && (
                      <div className="border-t border-[#E4E1F0] bg-white divide-y divide-[#EEF1F8]">
                        {TEST_PAYER_IDS.map((t) => (
                          <button
                            key={t.payerId}
                            type="button"
                            onClick={() => {
                              setPayerVpa(t.payerId);
                              setTestIdsOpen(false);
                              setError(null);
                            }}
                            className="w-full px-3 py-2 text-left hover:bg-[#F6F5FB] flex items-center justify-between gap-2 text-xs cursor-pointer"
                          >
                            <span className="font-mono font-medium" style={{ color: theme.base }}>
                              {t.payerId}
                            </span>
                            <span className="text-[#64748B] truncate">{t.expectedResult}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {error && (
                    <p className="text-xs font-medium text-[#B91C1C]" role="alert">
                      {error}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full rounded-xl border py-3 text-sm font-semibold money-tabular shadow-sm transition-opacity hover:opacity-95 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    style={accentButtonStyle}
                  >
                    {submitting ? 'Submitting…' : `Pay ${formatINR(view.amountPaise)}`}
                  </button>

                  <p className="text-center text-xs text-[#64748B]">
                    Tapping twice will not charge you twice.
                  </p>
                </form>
              )}

              {/* State 2: CHECKING WITH BANK (PENDING — NO Pay/Retry button, nothing red) */}
              {view.state === 'PENDING' && (
                <div className="paylite-card p-6 text-center space-y-4">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border-2 border-[#FDE68A] bg-[#FFFBEB]">
                    <Loader2 className="h-7 w-7 animate-spin text-[#B45309]" />
                  </div>
                  <div className="space-y-1.5">
                    <h1 className="text-lg font-bold text-[#0F172A]">We are checking with your bank</h1>
                    <p className="text-sm text-[#475569] leading-relaxed">
                      Please do not pay again. This can take a few minutes. You can close this page and open the link later.
                    </p>
                  </div>
                  <div className="pt-1 flex flex-col items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-3 py-1 text-xs font-semibold text-[#B45309]">
                      <Clock className="h-3.5 w-3.5" />
                      Pending
                    </span>
                    {view.payment && (
                      <code className="font-mono text-xs text-[#64748B]">{view.payment.id}</code>
                    )}
                  </div>
                </div>
              )}

              {/* State 3: PAID (SUCCEEDED) */}
              {view.state === 'SUCCEEDED' && view.payment && (
                <div className="paylite-card p-6 text-center space-y-5">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-[#BBF7D0] bg-[#F0FDF4]">
                    <CheckCircle2 className="h-8 w-8 text-[#15803D]" />
                  </div>
                  <div>
                    <h1 className="text-xl font-bold text-[#0F172A]">Payment successful</h1>
                    <p className="mt-1 text-sm text-[#475569]">
                      Paid to <span className="font-semibold text-[#0F172A]">{view.merchantName}</span>
                    </p>
                  </div>

                  <dl className="rounded-xl bg-[#F4F2FA] border border-[#E4E1F0] p-4 space-y-2.5 text-xs text-left">
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Order ID</dt>
                      <dd className="font-semibold text-[#0F172A]">{view.orderId}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Payment ID</dt>
                      <dd className="font-mono text-[#0F172A]">{view.payment.id}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#64748B]">Date & time</dt>
                      <dd className="text-[#0F172A] money-tabular">
                        {new Date(view.payment.updatedAt).toLocaleString('en-IN')}
                      </dd>
                    </div>
                  </dl>

                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={handleSaveReceipt}
                      className="w-full inline-flex items-center justify-center gap-2 rounded-xl border py-2.5 text-sm font-semibold shadow-sm transition-opacity hover:opacity-95 cursor-pointer"
                      style={accentButtonStyle}
                    >
                      <Download className="h-4 w-4" />
                      Save receipt
                    </button>
                    <button
                      type="button"
                      onClick={onDone}
                      className="w-full rounded-xl border border-[#D4DBE9] bg-white py-2.5 text-sm font-semibold text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                  <p className="text-xs text-[#64748B]">Test payment: no money moved</p>
                </div>
              )}

              {/* State 4: DECLINED (FAILED — retry appears ONLY here) */}
              {view.state === 'FAILED' && (
                <div className="paylite-card p-6 text-center space-y-5">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-[#FECACA] bg-[#FEF2F2]">
                    <XCircle className="h-8 w-8 text-[#B91C1C]" />
                  </div>
                  <div className="space-y-1.5">
                    <h1 className="text-xl font-bold text-[#0F172A]">Payment declined</h1>
                    <p className="text-sm text-[#475569]">
                      Your bank declined this payment. No money was taken.
                    </p>
                  </div>
                  {view.payment && (
                    <code className="block font-mono text-xs text-[#64748B]">
                      Reference: {view.payment.id}
                    </code>
                  )}
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleRetry()}
                      className="w-full rounded-xl border py-2.5 text-sm font-semibold shadow-sm transition-opacity hover:opacity-95 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                      style={accentButtonStyle}
                    >
                      Try again
                    </button>
                    <button
                      type="button"
                      onClick={onDone}
                      className="w-full rounded-xl border border-[#D4DBE9] bg-white py-2.5 text-sm font-semibold text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
                    >
                      Back to {view.merchantName}
                    </button>
                  </div>
                </div>
              )}

              {/* State 5: EXPIRED */}
              {view.state === 'EXPIRED' && (
                <div className="paylite-card p-6 text-center space-y-4">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-[#FECACA] bg-[#FEF2F2]">
                    <Clock className="h-7 w-7 text-[#B91C1C]" />
                  </div>
                  <h1 className="text-lg font-bold text-[#0F172A]">Payment link expired</h1>
                  <p className="text-sm text-[#475569]">
                    Ask {view.merchantName} to send you a fresh payment link for order {view.orderId}.
                  </p>
                  <button
                    type="button"
                    onClick={onDone}
                    className="w-full rounded-xl border border-[#D4DBE9] bg-white py-2.5 text-sm font-semibold text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
                  >
                    Back to {view.merchantName}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <footer className="py-6 text-center text-xs text-[#64748B]">
        Powered by PayLite
      </footer>
    </div>
  );
}
