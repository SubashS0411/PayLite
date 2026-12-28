import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, XCircle } from 'lucide-react';
import { api } from '../api/client';
import type { ProofResult, ProofScenarioId } from '../core/types';

const SCENARIOS: Array<{
  id: ProofScenarioId;
  title: string;
  description: string;
}> = [
  {
    id: 'burst_100',
    title: '100 identical requests',
    description: 'Concurrent burst with one idempotency key.',
  },
  {
    id: 'silent_bank',
    title: 'Bank takes money and goes silent',
    description: 'Worker recovers without a second debit.',
  },
  {
    id: 'lost_request',
    title: 'Request lost before the bank',
    description: 'Worker resends with the same reference.',
  },
  {
    id: 'repeat_webhook',
    title: 'Same webhook 5 times',
    description: 'Duplicate events apply at most once.',
  },
  {
    id: 'flip_contradiction',
    title: 'Approved then declined',
    description: 'Keeps Succeeded and flags for review.',
  },
];

export function ProofLabView({ onReviewUpdated }: { onReviewUpdated: () => void }) {
  const [runningId, setRunningId] = useState<ProofScenarioId | null>(null);
  const [result, setResult] = useState<ProofResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logOpen, setLogOpen] = useState(false);

  const runScenario = async (id: ProofScenarioId) => {
    setRunningId(id);
    setError(null);
    setLogOpen(false);
    try {
      const res = await api.runProofScenario(id);
      setResult(res);
      if (id === 'flip_contradiction') {
        onReviewUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Proof scenario failed to run.');
    } finally {
      setRunningId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold text-[#3D52A0]">Proof lab</p>
        <h1 className="mt-1 text-[28px] sm:text-[30px] font-bold tracking-tight text-[#0F172A] leading-tight">
          Never charged twice. Check for yourself.
        </h1>
      </div>

      {/* 5 Scenario Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {SCENARIOS.map((sc, idx) => {
          const isRunning = runningId === sc.id;
          const isPrimary = result ? result.scenarioId === sc.id : idx === 0;
          return (
            <div key={sc.id} className="paylite-card p-5 flex flex-col justify-between gap-4">
              <div>
                <h2 className="text-[15px] font-bold text-[#0F172A] leading-snug">{sc.title}</h2>
                <p className="mt-2 text-xs text-[#475569] leading-relaxed">{sc.description}</p>
              </div>
              <button
                type="button"
                disabled={runningId !== null}
                onClick={() => void runScenario(sc.id)}
                className={`w-full rounded-lg py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  isPrimary
                    ? 'paylite-btn-primary'
                    : 'border border-[#D4DBE9] bg-white text-[#0F172A] hover:bg-[#F4F2FA] disabled:opacity-60'
                }`}
              >
                {isRunning ? 'Running…' : 'Run'}
              </button>
            </div>
          );
        })}
      </div>

      {error && (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm font-medium text-[#B91C1C]" role="alert">
          {error}
        </div>
      )}

      {/* Evidence Panel */}
      <section className="paylite-card p-6 space-y-6" data-testid="evidence-panel">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#E5E8F2]">
          <div>
            <h2 className="text-base font-bold text-[#0F172A]">
              {result ? `Evidence panel · ${result.title}` : 'Evidence panel'}
            </h2>
            <p className="mt-0.5 text-xs text-[#64748B]">
              {result
                ? `${result.subtitle} Executed in ${result.durationMs} ms against the PayLite Spring Boot API and simulated mock bank (no real money).`
                : 'Select any scenario above to run a server-side verification against the local PayLite API and simulated mock bank.'}
            </p>
          </div>

          {result ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold tracking-wide ${
                result.passed
                  ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]'
                  : 'border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]'
              }`}
            >
              {result.passed ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <XCircle className="h-3.5 w-3.5" />
              )}
              {result.passed ? 'PASS' : 'FAIL'}
            </span>
          ) : (
            <span className="inline-flex items-center rounded-full border border-[#D4DBE9] bg-[#F8FAFC] px-3 py-1 text-xs font-medium text-[#475569]">
              Ready
            </span>
          )}
        </div>

        {/* 4 Metric Tiles */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: 'Requests sent', value: result ? String(result.requestsSent) : '—', accent: false },
            { label: 'Payments created', value: result ? String(result.paymentsCreated) : '—', accent: false },
            { label: 'Debit requests to bank', value: result ? String(result.debitRequestsToBank) : '—', accent: false },
            { label: 'Debits taken', value: result ? String(result.debitsTaken) : '—', accent: Boolean(result && result.debitsTaken <= 1) },
          ].map((tile) => (
            <div key={tile.label} className="rounded-xl bg-[#F3F1FA] border border-[#E4E1F0] p-4 sm:p-5">
              <div className="text-xs font-medium text-[#475569]">{tile.label}</div>
              <div
                className={`mt-2.5 text-[32px] font-bold leading-none money-tabular ${
                  tile.accent ? 'text-[#15803D]' : 'text-[#0F172A]'
                }`}
              >
                {tile.value}
              </div>
            </div>
          ))}
        </div>

        {/* 100-Response Grid when burst_100 ran */}
        {result && result.tiles && result.tiles.length > 0 && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#0F172A]">
                100 HTTP replies (all returned <code className="font-mono">{result.paymentId.slice(0, 12)}</code>)
              </span>
              <span className="text-[#475569] money-tabular">{result.summaryLine}</span>
            </div>
            <div
              className="rounded-xl bg-[#F3F1FA] border border-[#E4E1F0] p-3 grid grid-cols-10 gap-1.5"
              data-testid="burst-grid"
              aria-label="100 concurrent HTTP response tiles"
            >
              {result.tiles.map((tile) => {
                const isCreated = tile.httpStatus === 201;
                const isReplayed = tile.httpStatus === 200 && tile.replayed;
                const colorClass = isCreated
                  ? 'bg-[#3D52A0]'
                  : isReplayed
                    ? 'bg-[#15803D]'
                    : 'bg-[#DC2626]';
                return (
                  <div
                    key={tile.index}
                    title={`Request #${tile.index + 1}: HTTP ${tile.httpStatus}${tile.replayed ? ' (Idempotent-Replayed)' : ''}`}
                    className={`h-3.5 rounded-[4px] ${colorClass}`}
                  />
                );
              })}
            </div>
          </div>
        )}

        {result && !result.tiles && (
          <div className="rounded-xl bg-[#F3F1FA] border border-[#E4E1F0] px-4 py-3 text-xs font-medium text-[#334155]">
            {result.summaryLine} · Order <code className="font-mono font-semibold">{result.orderId}</code> · Final status: <span className="font-semibold">{result.finalStatus}</span>
            {result.needsReview ? ' (Flagged for review)' : ''}
          </div>
        )}

        {/* Collapsible Event Log */}
        {result && (
          <div className="rounded-xl border border-[#E4E1F0] bg-[#F6F5FB] overflow-hidden">
            <button
              type="button"
              onClick={() => setLogOpen((o) => !o)}
              aria-expanded={logOpen}
              className="w-full flex items-center justify-between px-4 py-3 text-xs font-semibold text-[#0F172A] hover:bg-[#EDE8F5]/70 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                {logOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                Event log ({result.eventLog.length} entries)
              </span>
            </button>
            {logOpen && (
              <div className="border-t border-[#E4E1F0] bg-white divide-y divide-[#EEF1F8] text-xs">
                {result.eventLog.map((entry, idx) => (
                  <div key={idx} className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[#0F172A]">{entry.label}:</span>{' '}
                      <span className="text-[#475569]">{entry.detail}</span>
                    </div>
                    <time className="font-mono text-[#64748B] shrink-0">
                      {new Date(entry.at).toLocaleTimeString('en-IN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        fractionalSecondDigits: 3,
                      })}
                    </time>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
