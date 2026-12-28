import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../api/client';
import type { PaymentDetailResponse } from '../core/types';
import { formatINR } from '../core/money';
import { NeedsReviewBadge, PaymentStatusBadge } from '../components/StatusBadge';
import { CopyButton } from '../components/CopyButton';

export function PaymentDetailView({
  paymentId,
  onBack,
}: {
  paymentId: string;
  onBack: () => void;
}) {
  const [data, setData] = useState<PaymentDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getPaymentDetail(paymentId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment not found.');
    } finally {
      setLoading(false);
    }
  }, [paymentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCheckNow = async () => {
    setChecking(true);
    try {
      const res = await api.checkPaymentStatus(paymentId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check status.');
    } finally {
      setChecking(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-5">
        <div className="h-5 w-36 rounded bg-[#DDE3F0] animate-pulse" />
        <div className="paylite-card p-6 h-28 animate-pulse bg-white/80" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="paylite-card p-6 h-80 lg:col-span-8 animate-pulse bg-white/80" />
          <div className="paylite-card p-6 h-80 lg:col-span-4 animate-pulse bg-white/80" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to payments
        </button>
        <div className="paylite-card p-10 text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-[#B91C1C]" />
          <h2 className="mt-3 text-base font-semibold text-[#0F172A]">Payment not found</h2>
          <p className="mt-1 text-sm text-[#475569]">{error}</p>
        </div>
      </div>
    );
  }

  const { payment, history, webhooks, bankCalls = [] } = data;

  return (
    <div className="space-y-5">
      <div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to payments
        </button>
        <p className="mt-1 text-sm text-[#475569]">Payment detail</p>
      </div>

      {/* Header Card */}
      <section className="paylite-card p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[36px] font-bold tracking-tight text-[#0F172A] money-tabular leading-none">
              {formatINR(payment.amountPaise)}
            </h1>
            <PaymentStatusBadge status={payment.status} />
            {payment.needsReview && <NeedsReviewBadge />}
          </div>
          <p className="mt-2.5 text-sm text-[#475569]">
            Order <span className="font-semibold text-[#0F172A]">{payment.orderId}</span>
          </p>
        </div>

        <div className="space-y-2 text-xs">
          <div className="flex items-center justify-between lg:justify-end gap-3">
            <span className="text-[#64748B]">Payment ID</span>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#EDE8F5]/80 px-2.5 py-1 font-mono text-[13px] text-[#0F172A]">
              {payment.id}
            </span>
            <CopyButton value={payment.id} label="payment ID" iconOnly />
          </div>
          <div className="flex items-center justify-between lg:justify-end gap-3">
            <span className="text-[#64748B]">Idempotency key</span>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#EDE8F5]/80 px-2.5 py-1 font-mono text-[13px] text-[#0F172A] max-w-[260px] truncate">
              {payment.idempotencyKey}
            </span>
            <CopyButton value={payment.idempotencyKey} label="idempotency key" iconOnly />
          </div>
        </div>
      </section>

      {/* Main Split: Timeline + Details */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section className="paylite-card p-6 lg:col-span-8">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#EEF1F8]">
            <h2 className="text-base font-semibold text-[#0F172A]">Payment timeline</h2>
            {payment.status === 'PENDING' && (
              <button
                type="button"
                disabled={checking}
                onClick={() => void handleCheckNow()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4DBE9] bg-white px-3 py-1.5 text-xs font-semibold text-[#3D52A0] hover:bg-[#F4F2FA] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
                Check bank status now
              </button>
            )}
          </div>

          <ol className="mt-5 relative space-y-6 before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-px before:bg-[#DDE3F0]">
            {history.map((entry) => {
              const dotColor =
                entry.event === 'BANK_APPROVED'
                  ? 'bg-[#15803D]'
                  : entry.event === 'BANK_DECLINED'
                    ? 'bg-[#B91C1C]'
                    : entry.event === 'CONTRADICTION_FLAGGED' || entry.event === 'AMOUNT_MISMATCH'
                      ? 'bg-[#7E22CE]'
                      : entry.event === 'BANK_TIMED_OUT' || entry.event === 'SENT_TO_BANK' || entry.event === 'STATUS_CHECK'
                        ? 'bg-[#B45309]'
                        : 'bg-[#3D52A0]';

              const titleColor =
                entry.event === 'BANK_APPROVED'
                  ? 'text-[#15803D]'
                  : entry.event === 'BANK_DECLINED'
                    ? 'text-[#B91C1C]'
                    : entry.event === 'CONTRADICTION_FLAGGED'
                      ? 'text-[#7E22CE]'
                      : 'text-[#0F172A]';

              return (
                <li key={entry.id} className="relative pl-7">
                  <span
                    className={`absolute left-0 top-1.5 h-[11px] w-[11px] rounded-full ring-4 ring-white ${dotColor}`}
                    aria-hidden="true"
                  />
                  <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1">
                    <h3 className={`text-sm font-semibold ${titleColor}`}>{entry.title}</h3>
                    <time className="font-mono text-xs text-[#64748B] money-tabular shrink-0">
                      {new Date(entry.at).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        fractionalSecondDigits: 3,
                        hour12: true,
                      })}
                    </time>
                  </div>
                  <p className="mt-1 text-[13px] text-[#475569] leading-relaxed">{entry.detail}</p>
                  {entry.badgeNote && (
                    <span className="mt-2 inline-flex items-center rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1 text-xs font-medium text-[#B45309]">
                      {entry.badgeNote}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </section>

        <aside className="paylite-card p-6 lg:col-span-4 space-y-4">
          <h2 className="text-base font-semibold text-[#0F172A] pb-3 border-b border-[#EEF1F8]">
            Details
          </h2>

          <dl className="divide-y divide-[#EEF1F8] text-sm">
            <div className="py-3 first:pt-0">
              <dt className="text-xs font-medium text-[#64748B]">Payer ID</dt>
              <dd className="mt-1 font-mono text-[13px] text-[#0F172A] break-all">{payment.payerVpa}</dd>
            </div>
            <div className="py-3">
              <dt className="text-xs font-medium text-[#64748B]">Note</dt>
              <dd className="mt-1 text-[#0F172A]">{payment.note}</dd>
            </div>
            <div className="py-3">
              <dt className="text-xs font-medium text-[#64748B]">Created time</dt>
              <dd className="mt-1 text-[#0F172A] money-tabular">
                {new Date(payment.createdAt).toLocaleString('en-IN', {
                  day: '2-digit',
                  month: 'short',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </dd>
            </div>
            <div className="py-3">
              <dt className="text-xs font-medium text-[#64748B]">Status checks made</dt>
              <dd className="mt-1 font-semibold text-[#0F172A] money-tabular">{payment.checkCount}</dd>
            </div>
            <div className="py-3 last:pb-0">
              <dt className="text-xs font-medium text-[#64748B]">Webhooks received</dt>
              <dd className="mt-1 text-[#0F172A] money-tabular">
                {payment.webhookCount}
                {payment.verifiedWebhookCount > 0 ? ' (Signature verified)' : ''}
              </dd>
            </div>
            {payment.debitRef && (
              <div className="pt-3">
                <dt className="text-xs font-medium text-[#64748B]">Bank debit reference</dt>
                <dd className="mt-1 font-mono text-[13px] text-[#0F172A]">{payment.debitRef}</dd>
              </div>
            )}
          </dl>
        </aside>
      </div>

      {/* Bank Calls */}
      <section className="paylite-card overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EEF1F8] flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#0F172A]">Bank calls</h2>
          <span className="text-xs text-[#64748B] money-tabular">
            {bankCalls.length} {bankCalls.length === 1 ? 'call' : 'calls'}
          </span>
        </div>
        {bankCalls.length === 0 ? (
          <p className="px-6 py-6 text-xs text-[#64748B]">
            No outgoing bank calls have been recorded for this payment yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#EDE8F5]/75 border-b border-[#DDE3F0] text-xs font-medium text-[#475569]">
                  <th className="py-2.5 pl-6 pr-3">Kind</th>
                  <th className="py-2.5 px-3">HTTP</th>
                  <th className="py-2.5 px-3">Outcome</th>
                  <th className="py-2.5 px-3">Debit ref</th>
                  <th className="py-2.5 px-3 text-right">Duration</th>
                  <th className="py-2.5 pl-3 pr-6 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEDF5] text-xs">
                {bankCalls.map((call) => (
                  <tr key={call.id}>
                    <td className="py-3 pl-6 pr-3 font-medium text-[#0F172A] whitespace-nowrap">
                      {call.kind === 'DEBIT' ? 'Debit' : 'Status check'}
                    </td>
                    <td className="py-3 px-3 font-mono text-[#334155] whitespace-nowrap money-tabular">
                      {call.httpStatus ?? 'Timeout'}
                    </td>
                    <td className="py-3 px-3 font-medium text-[#334155] whitespace-nowrap">
                      {call.outcome}
                    </td>
                    <td className="py-3 px-3 font-mono text-[#475569] whitespace-nowrap">
                      {call.debitRef ?? '—'}
                    </td>
                    <td className="py-3 px-3 text-right font-mono text-[#475569] whitespace-nowrap money-tabular">
                      {call.durationMs} ms
                    </td>
                    <td className="py-3 pl-3 pr-6 text-right text-[#64748B] money-tabular whitespace-nowrap">
                      {new Date(call.at).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Webhook Deliveries with Signature Result */}
      <section className="paylite-card overflow-hidden">
        <div className="px-6 py-4 border-b border-[#EEF1F8] flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#0F172A]">Webhook deliveries</h2>
          <span className="text-xs text-[#64748B] money-tabular">
            {webhooks.length} {webhooks.length === 1 ? 'event' : 'events'}
          </span>
        </div>
        {webhooks.length === 0 ? (
          <p className="px-6 py-6 text-xs text-[#64748B]">
            No bank webhooks have been recorded for this payment yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#EDE8F5]/75 border-b border-[#DDE3F0] text-xs font-medium text-[#475569]">
                  <th className="py-2.5 pl-6 pr-3">Event ID</th>
                  <th className="py-2.5 px-3">Outcome</th>
                  <th className="py-2.5 px-3">Signature</th>
                  <th className="py-2.5 px-3">Disposition</th>
                  <th className="py-2.5 pl-3 pr-6 text-right">Received</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEDF5] text-xs">
                {webhooks.map((w) => (
                  <tr key={w.eventId}>
                    <td className="py-3 pl-6 pr-3 font-mono text-[#0F172A] whitespace-nowrap">
                      {w.eventId}
                    </td>
                    <td className="py-3 px-3 text-[#334155] whitespace-nowrap">
                      {w.outcome ?? '—'}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      {w.signatureStatus === 'VERIFIED' ? (
                        <span className="inline-flex items-center gap-1 font-medium text-[#15803D]">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Verified
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-[#B91C1C]">
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Rejected
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 font-medium text-[#334155] whitespace-nowrap">
                      {w.disposition.replaceAll('_', ' ')}
                    </td>
                    <td className="py-3 pl-3 pr-6 text-right text-[#64748B] money-tabular whitespace-nowrap">
                      {new Date(w.receivedAt).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
