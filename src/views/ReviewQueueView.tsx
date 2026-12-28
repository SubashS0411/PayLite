import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Inbox, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type { PaymentStatus, ReviewAction, ReviewCase } from '../core/types';
import { formatINR } from '../core/money';
import { NeedsReviewBadge, PaymentStatusBadge } from '../components/StatusBadge';

export function ReviewQueueView({
  onCaseCountChange,
}: {
  onCaseCountChange: (count: number) => void;
}) {
  const [openCases, setOpenCases] = useState<ReviewCase[]>([]);
  const [resolved, setResolved] = useState<Array<ReviewAction & { orderId: string; status: PaymentStatus }>>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [closingId, setClosingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.getReviewQueue();
      setOpenCases(res.openCases);
      setResolved(res.resolvedActions);
      onCaseCountChange(res.openCases.length);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load review queue.');
    } finally {
      setLoading(false);
    }
  }, [onCaseCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleClose = async (paymentId: string) => {
    const note = (notes[paymentId] || '').trim();
    if (!note) {
      setErrors((prev) => ({
        ...prev,
        [paymentId]: 'Enter a resolution note before closing this case.',
      }));
      return;
    }
    setClosingId(paymentId);
    setErrors((prev) => ({ ...prev, [paymentId]: '' }));
    try {
      const res = await api.closeReviewCase(paymentId, note);
      setOpenCases(res.openCases);
      setResolved(res.resolvedActions);
      onCaseCountChange(res.openCases.length);
    } catch (err) {
      setErrors((prev) => ({
        ...prev,
        [paymentId]: err instanceof Error ? err.message : 'Could not close case.',
      }));
    } finally {
      setClosingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-baseline justify-between gap-4">
        <h1 className="text-[28px] font-bold tracking-tight text-[#0F172A] leading-tight">
          Review queue
        </h1>
        <span className="text-xs font-medium text-[#475569] money-tabular">
          {openCases.length} open {openCases.length === 1 ? 'case' : 'cases'}
        </span>
      </div>

      {loading ? (
        <div className="paylite-card p-6 h-52 animate-pulse bg-white/80" />
      ) : loadError ? (
        <div className="paylite-card py-14 px-6 text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-[#B91C1C]" />
          <h2 className="mt-3 text-base font-semibold text-[#0F172A]">Could not load review queue</h2>
          <p className="mt-1 text-sm text-[#475569]">{loadError}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[#DDE3F0] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
          >
            <RefreshCw className="h-4 w-4" />
            Reload
          </button>
        </div>
      ) : openCases.length === 0 ? (
        <div className="paylite-card py-16 px-6 text-center">
          <Inbox className="mx-auto h-8 w-8 text-[#64748B]" />
          <h2 className="mt-3 text-base font-semibold text-[#0F172A]">Nothing to review</h2>
          <p className="mt-1 text-sm text-[#475569] max-w-md mx-auto">
            All bank responses match their recorded payment status. Contradictions will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {openCases.map((rc) => {
            const p = rc.payment;
            return (
              <article key={p.id} className="paylite-card p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E5E8F2]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-base font-bold text-[#0F172A]">{p.orderId}</span>
                    <span className="text-base font-bold text-[#0F172A] money-tabular">
                      {formatINR(p.amountPaise)}
                    </span>
                    <PaymentStatusBadge status={p.status} />
                    <NeedsReviewBadge />
                  </div>
                  <code className="font-mono text-xs text-[#64748B]">{p.id.slice(0, 12)}</code>
                </div>

                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">
                    {p.reviewReason || 'Contradictory bank messages received'}
                  </h2>

                  <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-xl border border-[#DCE3F0] bg-[#FAFBFD] p-4">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span
                          className={`font-semibold ${
                            rc.firstMessage.tone === 'success'
                              ? 'text-[#15803D]'
                              : rc.firstMessage.tone === 'error'
                                ? 'text-[#B91C1C]'
                                : 'text-[#475569]'
                          }`}
                        >
                          {rc.firstMessage.label}
                        </span>
                        <time className="font-mono text-[#64748B] money-tabular">
                          {new Date(rc.firstMessage.at).toLocaleTimeString('en-IN')}
                        </time>
                      </div>
                      <pre className="mt-2 font-mono text-xs text-[#0F172A] whitespace-pre-wrap break-all">
                        {rc.firstMessage.payload}
                      </pre>
                    </div>

                    <div className="rounded-xl border border-[#DCE3F0] bg-[#FAFBFD] p-4">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span
                          className={`font-semibold ${
                            rc.secondMessage.tone === 'error'
                              ? 'text-[#B91C1C]'
                              : rc.secondMessage.tone === 'success'
                                ? 'text-[#15803D]'
                                : 'text-[#475569]'
                          }`}
                        >
                          {rc.secondMessage.label}
                        </span>
                        <time className="font-mono text-[#64748B] money-tabular">
                          {new Date(rc.secondMessage.at).toLocaleTimeString('en-IN')}
                        </time>
                      </div>
                      <pre className="mt-2 font-mono text-xs text-[#0F172A] whitespace-pre-wrap break-all">
                        {rc.secondMessage.payload}
                      </pre>
                    </div>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={`note-${p.id}`}
                    className="block text-xs font-semibold text-[#0F172A] mb-1.5"
                  >
                    Resolution note
                  </label>
                  <textarea
                    id={`note-${p.id}`}
                    rows={3}
                    value={notes[p.id] ?? ''}
                    onChange={(e) => {
                      setNotes((prev) => ({ ...prev, [p.id]: e.target.value }));
                      if (errors[p.id]) setErrors((prev) => ({ ...prev, [p.id]: '' }));
                    }}
                    placeholder="Record why this case was closed (e.g. bank confirmed original debit settled)"
                    className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#64748B]"
                  />
                  {errors[p.id] && (
                    <p className="mt-1.5 text-xs font-medium text-[#B91C1C]" role="alert">
                      {errors[p.id]}
                    </p>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-xs text-[#64748B]">
                    Closing a case does not change the payment status.
                  </p>
                  <button
                    type="button"
                    disabled={closingId === p.id}
                    onClick={() => void handleClose(p.id)}
                    className="paylite-btn-primary rounded-lg px-4 py-2 text-sm font-semibold whitespace-nowrap self-end sm:self-auto cursor-pointer"
                  >
                    {closingId === p.id ? 'Closing…' : 'Close case'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {resolved.length > 0 && (
        <section className="pt-3 space-y-3">
          <h2 className="text-sm font-semibold text-[#475569]">Recently closed</h2>
          <div className="paylite-card divide-y divide-[#EAEDF5]">
            {resolved.map((action) => (
              <div key={action.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-4 w-4 text-[#15803D] mt-0.5 shrink-0" />
                  <div>
                    <span className="font-semibold text-[#0F172A]">{action.orderId}</span>
                    <span className="text-[#64748B]"> — {action.note}</span>
                  </div>
                </div>
                <div className="text-xs text-[#64748B] money-tabular shrink-0">
                  {action.actor} · {new Date(action.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
