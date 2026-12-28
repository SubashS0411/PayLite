import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Flag,
  Plus,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { api } from '../api/client';
import type { OverviewMetrics } from '../core/types';
import { formatINR } from '../core/money';
import { PaymentStatusBadge } from '../components/StatusBadge';
import { DailyTrendChart } from '../components/DailyTrendChart';

export function OverviewView({
  onNavigate,
  onSelectPayment,
}: {
  onNavigate: (href: string) => void;
  onSelectPayment: (id: string) => void;
}) {
  const [data, setData] = useState<OverviewMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportedOk, setExportedOk] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleExportCsv = async () => {
    setExporting(true);
    setExportError(null);
    setExportedOk(false);
    try {
      await api.exportReconciliationCsv();
      setExportedOk(true);
      window.setTimeout(() => setExportedOk(false), 3200);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not export CSV.');
    } finally {
      setExporting(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getOverview();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="h-8 w-40 rounded-lg bg-[#DDE3F0]/70 animate-pulse" />
          <div className="h-10 w-44 rounded-lg bg-[#DDE3F0]/70 animate-pulse" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="paylite-card p-5 h-28 animate-pulse bg-white/80" />
          ))}
        </div>
        <div className="paylite-card p-6 h-64 animate-pulse bg-white/80" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="paylite-card p-8 text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-[#B91C1C]" />
        <h2 className="mt-3 text-base font-semibold text-[#0F172A]">Could not load overview</h2>
        <p className="mt-1 text-sm text-[#475569]">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[#DDE3F0] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
        >
          <RefreshCw className="h-4 w-4" />
          Reload
        </button>
      </div>
    );
  }

  const maxBarTotal = Math.max(
    1,
    ...data.hourly.map((h) => h.succeeded + h.pending + h.failed),
  );

  return (
    <div className="space-y-7">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-bold tracking-tight text-[#0F172A] leading-tight">
            Overview
          </h1>
          <p className="mt-1 text-sm text-[#475569]">
            Live snapshot of idempotent collections, pending checks, and open contradictions.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            disabled={exporting}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#C9D3EC] bg-white px-4 py-2.5 text-sm font-semibold text-[#2F428A] shadow-xs hover:bg-[#F3F5FC] hover:border-[#7091E6] transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
          >
            {exportedOk ? (
              <Check className="h-4 w-4 text-[#15803D]" />
            ) : (
              <Download className="h-4 w-4 text-[#3D52A0]" />
            )}
            {exporting ? 'Exporting…' : exportedOk ? 'CSV downloaded' : 'Export CSV'}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/links')}
            className="paylite-btn-primary inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Create payment link
          </button>
        </div>
      </div>
      {exportError && (
        <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-2 text-xs text-[#B91C1C]" role="alert">
          {exportError}
        </div>
      )}

      {/* Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="paylite-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#475569]">
            <span>Collected today</span>
            <Wallet className="h-4 w-4 text-[#3D52A0]" aria-hidden="true" />
          </div>
          <div className="mt-3 text-[28px] font-bold tracking-tight text-[#0F172A] money-tabular leading-none">
            {formatINR(data.collectedTodayPaise)}
          </div>
          <div className="mt-2.5 text-xs text-[#64748B]">
            {data.succeededTodayCount} succeeded {data.succeededTodayCount === 1 ? 'payment' : 'payments'}
          </div>
        </div>

        <div className="paylite-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#475569]">
            <span>Success rate</span>
            <CheckCircle2 className="h-4 w-4 text-[#15803D]" aria-hidden="true" />
          </div>
          <div className="mt-3 text-[28px] font-bold tracking-tight text-[#0F172A] money-tabular leading-none">
            {data.successRatePct.toFixed(1)}%
          </div>
          <div className="mt-2.5 text-xs text-[#64748B]">
            Of finalized bank responses
          </div>
        </div>

        <div className="paylite-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#475569]">
            <span>Pending now</span>
            <Clock className="h-4 w-4 text-[#B45309]" aria-hidden="true" />
          </div>
          <div className="mt-3 text-[28px] font-bold tracking-tight text-[#0F172A] money-tabular leading-none">
            {data.pendingCount}
          </div>
          <div className="mt-2.5 text-xs text-[#64748B]">
            {data.pendingOverFiveMinCount} pending over 5 minutes
          </div>
        </div>

        <div className="paylite-card p-5">
          <div className="flex items-center justify-between text-xs font-medium text-[#475569]">
            <span>Needs review</span>
            <Flag className="h-4 w-4 text-[#7E22CE]" aria-hidden="true" />
          </div>
          <div className="mt-3 text-[28px] font-bold tracking-tight text-[#0F172A] money-tabular leading-none">
            {data.needsReviewCount}
          </div>
          <div className="mt-2.5 text-xs text-[#64748B]">
            Contradictory bank messages
          </div>
        </div>
      </div>

      {/* Daily Transaction Volume & Success Rate Line Chart */}
      <DailyTrendChart data={data.dailyTrend} />

      {/* Chart + Needs Attention Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <section className="paylite-card p-6 lg:col-span-7 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">Payments by window</h2>
              <p className="text-xs text-[#64748B] mt-0.5">Last 6 hours grouped by outcome</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-[#475569]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#3D52A0]" aria-hidden="true" />
                Succeeded
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#D97706]" aria-hidden="true" />
                Pending
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#DC2626]" aria-hidden="true" />
                Failed
              </span>
            </div>
          </div>

          <div className="mt-8 flex-1 flex items-end justify-between gap-3 sm:gap-5 min-h-[180px] border-b border-[#E5E8F2] pb-2">
            {data.hourly.map((bucket, idx) => {
              const total = bucket.succeeded + bucket.pending + bucket.failed;
              const sH = Math.round((bucket.succeeded / maxBarTotal) * 145);
              const pH = Math.round((bucket.pending / maxBarTotal) * 145);
              const fH = Math.round((bucket.failed / maxBarTotal) * 145);
              return (
                <div key={`${bucket.hourLabel}-${idx}`} className="flex-1 flex flex-col items-center justify-end gap-2 group">
                  <span className="text-[11px] font-medium text-[#64748B] money-tabular">
                    {total}
                  </span>
                  <div
                    className="w-full max-w-[44px] flex flex-col-reverse gap-0.5 rounded-t-md overflow-hidden"
                    title={`${bucket.hourLabel}: ${bucket.succeeded} succeeded, ${bucket.pending} pending, ${bucket.failed} failed`}
                  >
                    {bucket.succeeded > 0 && (
                      <div className="w-full bg-[#3D52A0] transition-all" style={{ height: Math.max(8, sH) }} />
                    )}
                    {bucket.pending > 0 && (
                      <div className="w-full bg-[#D97706] transition-all" style={{ height: Math.max(8, pH) }} />
                    )}
                    {bucket.failed > 0 && (
                      <div className="w-full bg-[#DC2626] transition-all" style={{ height: Math.max(8, fH) }} />
                    )}
                    {total === 0 && <div className="w-full h-1.5 bg-[#E5E8F2] rounded-full" />}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-2.5 flex justify-between gap-3 sm:gap-5">
            {data.hourly.map((bucket, idx) => (
              <div key={`${bucket.hourLabel}-${idx}`} className="flex-1 text-center text-[11px] text-[#64748B] whitespace-nowrap">
                {bucket.hourLabel}
              </div>
            ))}
          </div>
        </section>

        <section className="paylite-card p-6 lg:col-span-5 flex flex-col">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#0F172A]">Needs your attention</h2>
            <button
              type="button"
              onClick={() => onNavigate('/review')}
              className="text-xs font-semibold text-[#3D52A0] hover:underline whitespace-nowrap cursor-pointer"
            >
              Open review queue
            </button>
          </div>

          {data.attentionCases.length === 0 ? (
            <div className="mt-6 flex-1 flex flex-col items-center justify-center rounded-xl bg-[#F6F5FB] border border-[#E7E5F2] p-6 text-center">
              <CheckCircle2 className="h-7 w-7 text-[#15803D]" />
              <p className="mt-2 text-sm font-semibold text-[#0F172A]">Everything looks healthy</p>
              <p className="mt-1 text-xs text-[#64748B]">No open contradictions or stalled payments.</p>
            </div>
          ) : (
            <div className="mt-4 space-y-2.5 flex-1">
              {data.attentionCases.slice(0, 4).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    item.kind === 'contradiction'
                      ? onNavigate('/review')
                      : onSelectPayment(item.paymentId)
                  }
                  className="w-full text-left rounded-xl border border-[#E4E7F2] bg-[#FAFBFD] hover:bg-[#F3F2FA] px-4 py-3 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {item.kind === 'contradiction' ? (
                        <Flag className="h-3.5 w-3.5 text-[#7E22CE] shrink-0" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 text-[#B45309] shrink-0" />
                      )}
                      <span className="text-sm font-semibold text-[#0F172A] truncate">
                        {item.title}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[#64748B] truncate">{item.subtitle}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-semibold text-[#0F172A] money-tabular">
                      {formatINR(item.amountPaise)}
                    </div>
                    <ArrowRight className="ml-auto mt-0.5 h-3.5 w-3.5 text-[#64748B]" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Recent Payments Table */}
      <section className="paylite-card overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E5E8F2]">
          <h2 className="text-base font-semibold text-[#0F172A]">Recent payments</h2>
          <button
            type="button"
            onClick={() => onNavigate('/payments')}
            className="text-xs font-semibold text-[#3D52A0] hover:underline whitespace-nowrap cursor-pointer"
          >
            View all payments
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#EDE8F5]/65 border-b border-[#DDE3F0] text-xs font-medium text-[#475569]">
                <th className="py-3 pl-6 pr-3">Order ID</th>
                <th className="py-3 px-3 text-right">Amount</th>
                <th className="py-3 px-3">Payer ID</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 pl-3 pr-6 text-right">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAEDF5] text-sm">
              {data.recentPayments.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 px-6 text-center">
                    <p className="text-sm font-semibold text-[#0F172A]">No payments yet</p>
                    <p className="mt-1 text-xs text-[#64748B]">
                      Create a payment link or send a test API request to see payments appear here.
                    </p>
                  </td>
                </tr>
              ) : (
                data.recentPayments.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => onSelectPayment(p.id)}
                    className="hover:bg-[#F5F6FC] transition-colors cursor-pointer"
                  >
                    <td className="py-3.5 pl-6 pr-3 font-semibold text-[#0F172A] whitespace-nowrap">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectPayment(p.id);
                        }}
                        className="hover:text-[#3D52A0] cursor-pointer"
                      >
                        {p.orderId}
                      </button>
                    </td>
                    <td className="py-3.5 px-3 text-right font-semibold text-[#0F172A] money-tabular whitespace-nowrap">
                      {formatINR(p.amountPaise)}
                    </td>
                    <td className="py-3.5 px-3 font-mono text-xs text-[#475569] whitespace-nowrap">
                      {p.payerVpa}
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <PaymentStatusBadge status={p.status} needsReview={p.needsReview} />
                    </td>
                    <td className="py-3.5 pl-3 pr-6 text-right text-xs text-[#475569] money-tabular whitespace-nowrap">
                      {new Date(p.createdAt).toLocaleString('en-IN', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
