import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Calendar, Check, ChevronLeft, ChevronRight, Download, RefreshCw, Search } from 'lucide-react';
import { api } from '../api/client';
import type { Payment } from '../core/types';
import { formatINR } from '../core/money';
import { PaymentStatusBadge } from '../components/StatusBadge';
import { CopyButton } from '../components/CopyButton';

const FILTER_CHIPS: Array<{ id: string; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'CREATED', label: 'Created' },
  { id: 'PENDING', label: 'Pending' },
  { id: 'SUCCEEDED', label: 'Succeeded' },
  { id: 'FAILED', label: 'Failed' },
  { id: 'NEEDS_REVIEW', label: 'Needs review' },
];

const PAGE_SIZE = 10;

export function PaymentsView({ onSelectPayment }: { onSelectPayment: (id: string) => void }) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [range, setRange] = useState('all');
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const handleExportCsv = async () => {
    setExporting(true);
    setExportError(null);
    setExportMessage(null);
    try {
      const filename = await api.exportReconciliationCsv({
        status: statusFilter,
        search,
        range,
      });
      setExportMessage(`Exported ${filename}`);
      window.setTimeout(() => setExportMessage(null), 3500);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not export reconciliation CSV.');
    } finally {
      setExporting(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listPayments({
        status: statusFilter,
        search,
        range,
      });
      setPayments(res.payments);
      setPage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load payments.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, range]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [load]);

  const totalPages = Math.max(1, Math.ceil(payments.length / PAGE_SIZE));
  const clampedPage = Math.min(page, totalPages);
  const visible = payments.slice((clampedPage - 1) * PAGE_SIZE, clampedPage * PAGE_SIZE);
  const startIdx = payments.length === 0 ? 0 : (clampedPage - 1) * PAGE_SIZE + 1;
  const endIdx = Math.min(clampedPage * PAGE_SIZE, payments.length);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[28px] font-bold tracking-tight text-[#0F172A] leading-tight">
            Payments
          </h1>
          <p className="mt-1 text-sm text-[#475569]">
            Inspect every payment, status transition, and idempotency key. Export filtered rows for reconciliation.
          </p>
        </div>
        <div className="flex flex-col items-start sm:items-end gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            disabled={exporting}
            className="inline-flex items-center gap-2 rounded-lg border border-[#C9D3EC] bg-white px-4 py-2.5 text-sm font-semibold text-[#2F428A] shadow-xs hover:bg-[#F3F5FC] hover:border-[#7091E6] transition-colors disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
          >
            {exportMessage ? (
              <Check className="h-4 w-4 text-[#15803D]" />
            ) : (
              <Download className="h-4 w-4 text-[#3D52A0]" />
            )}
            {exporting ? 'Exporting CSV…' : exportMessage ? 'CSV downloaded' : 'Export CSV'}
          </button>
          {exportError && (
            <span className="text-xs text-[#B91C1C]" role="alert">
              {exportError}
            </span>
          )}
        </div>
      </div>

      {/* Search + Filter Chips + Range Picker */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-col md:flex-row md:items-center gap-3 flex-1 min-w-0">
          <div className="relative w-full md:w-72 shrink-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#64748B]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search order ID or payment ID"
              aria-label="Search order ID or payment ID"
              className="w-full rounded-lg border border-[#D4DBE9] bg-white pl-9 pr-3 py-2 text-sm text-[#0F172A] placeholder:text-[#64748B] shadow-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter payments by status">
            {FILTER_CHIPS.map((chip) => {
              const active = statusFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setStatusFilter(chip.id)}
                  aria-pressed={active}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#3D52A0] border-[#3D52A0] text-white shadow-xs'
                      : 'bg-white border-[#D4DBE9] text-[#334155] hover:bg-[#F4F2FA]'
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="relative shrink-0 self-start xl:self-auto">
          <Calendar className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#475569]" />
          <select
            value={range}
            onChange={(e) => setRange(e.target.value)}
            aria-label="Filter by date range"
            className="rounded-lg border border-[#D4DBE9] bg-white pl-9 pr-8 py-2 text-sm font-medium text-[#0F172A] shadow-xs cursor-pointer"
          >
            <option value="all">All dates</option>
            <option value="today">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="paylite-card overflow-hidden">
        {error ? (
          <div className="p-10 text-center">
            <AlertTriangle className="mx-auto h-7 w-7 text-[#B91C1C]" />
            <p className="mt-2 text-sm font-semibold text-[#0F172A]">{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-3 inline-flex items-center gap-2 rounded-lg border border-[#DDE3F0] bg-white px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reload
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#EDE8F5]/75 border-b border-[#DDE3F0] text-xs font-medium text-[#475569]">
                  <th className="py-3 pl-5 pr-3">Order ID</th>
                  <th className="py-3 px-3">Payment ID</th>
                  <th className="py-3 px-3 text-right">Amount</th>
                  <th className="py-3 px-3">Payer ID</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 pl-3 pr-5 text-right">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEDF5] text-sm">
                {loading && payments.length === 0 ? (
                  [1, 2, 3, 4, 5].map((i) => (
                    <tr key={i}>
                      <td colSpan={6} className="py-4 px-5">
                        <div className="h-5 w-full rounded bg-[#EEF1FA] animate-pulse" />
                      </td>
                    </tr>
                  ))
                ) : visible.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-14 px-6 text-center">
                      <p className="text-sm font-semibold text-[#0F172A]">No matching payments</p>
                      <p className="mt-1 text-xs text-[#64748B]">
                        Try clearing your search or choosing another status filter.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setSearch('');
                          setStatusFilter('ALL');
                          setRange('all');
                        }}
                        className="mt-4 rounded-lg border border-[#DDE3F0] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
                      >
                        Reset filters
                      </button>
                    </td>
                  </tr>
                ) : (
                  visible.map((p) => (
                    <tr
                      key={p.id}
                      onClick={() => onSelectPayment(p.id)}
                      className="hover:bg-[#F5F6FC] transition-colors cursor-pointer"
                    >
                      <td className="py-3 pl-5 pr-3 font-semibold text-[#0F172A] whitespace-nowrap">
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
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 font-mono text-[13px] text-[#334155]">
                          {p.id.slice(0, 12)}
                          <CopyButton value={p.id} label={`payment ID ${p.id}`} iconOnly />
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right font-semibold text-[#0F172A] money-tabular whitespace-nowrap">
                        {formatINR(p.amountPaise)}
                      </td>
                      <td className="py-3 px-3 font-mono text-[13px] text-[#475569] whitespace-nowrap">
                        {p.payerVpa}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <PaymentStatusBadge status={p.status} needsReview={p.needsReview} />
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right text-xs text-[#475569] money-tabular whitespace-nowrap">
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
        )}
      </div>

      {/* Pagination Footer */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#475569]">
        <div>
          Showing <span className="font-semibold text-[#0F172A] money-tabular">{startIdx}–{endIdx}</span> of{' '}
          <span className="font-semibold text-[#0F172A] money-tabular">{payments.length}</span> payments
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={clampedPage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-[#D4DBE9] bg-white px-3 py-1.5 text-xs font-medium text-[#334155] disabled:opacity-50 disabled:cursor-not-allowed hover:bg-[#F4F2FA] cursor-pointer"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Previous
          </button>
          {Array.from({ length: totalPages }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setPage(n)}
              aria-current={clampedPage === n ? 'page' : undefined}
              className={`h-8 w-8 rounded-lg border text-xs font-semibold money-tabular cursor-pointer ${
                clampedPage === n
                  ? 'border-[#3D52A0] bg-[#EEF1FC] text-[#3D52A0]'
                  : 'border-[#D4DBE9] bg-white text-[#475569] hover:bg-[#F4F2FA]'
              }`}
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            disabled={clampedPage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-[#D4DBE9] bg-white px-3 py-1.5 text-xs font-medium text-[#334155] disabled:opacity-50 disabled:cursor-not-allowed hover:bg-[#F4F2FA] cursor-pointer"
          >
            Next
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
