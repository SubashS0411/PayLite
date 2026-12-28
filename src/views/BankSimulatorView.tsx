import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import type { SimulatorConfig } from '../core/types';
import { TEST_PAYER_IDS } from '../core/types';

export function BankSimulatorView() {
  const [config, setConfig] = useState<SimulatorConfig>({
    approvePct: 70,
    declinePct: 15,
    timeoutPct: 15,
    responseDelayMs: 250,
    webhookDelayMs: 1200,
    webhookRepeatCount: 1,
    sendContradictoryResult: false,
    neverSendWebhook: false,
    timingProfile: 'demo',
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.getSimulatorConfig();
      setConfig(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load simulator settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const updateMix = (field: 'approvePct' | 'declinePct' | 'timeoutPct', nextValue: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextValue)));
    const remaining = 100 - clamped;
    setSavedMsg(null);
    setConfig((prev) => {
      if (field === 'approvePct') {
        const otherSum = prev.declinePct + prev.timeoutPct;
        const declinePct = otherSum === 0 ? Math.floor(remaining / 2) : Math.round((prev.declinePct / otherSum) * remaining);
        return { ...prev, approvePct: clamped, declinePct, timeoutPct: remaining - declinePct };
      }
      if (field === 'declinePct') {
        const otherSum = prev.approvePct + prev.timeoutPct;
        const approvePct = otherSum === 0 ? remaining : Math.round((prev.approvePct / otherSum) * remaining);
        return { ...prev, declinePct: clamped, approvePct, timeoutPct: remaining - approvePct };
      }
      const otherSum = prev.approvePct + prev.declinePct;
      const approvePct = otherSum === 0 ? remaining : Math.round((prev.approvePct / otherSum) * remaining);
      return { ...prev, timeoutPct: clamped, approvePct, declinePct: remaining - approvePct };
    });
  };

  const handleApply = async () => {
    setSaving(true);
    setSavedMsg(null);
    setErrorMsg(null);
    try {
      const saved = await api.updateSimulatorConfig(config);
      setConfig(saved);
      setSavedMsg('Simulator settings applied to the mock bank.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not apply simulator settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    setSavedMsg(null);
    setErrorMsg(null);
    try {
      const reset = await api.resetSimulatorConfig();
      setConfig(reset);
      setSavedMsg('Simulator reset to default 70 / 15 / 15 mix.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not reset simulator settings.');
    } finally {
      setSaving(false);
    }
  };

  const total = config.approvePct + config.declinePct + config.timeoutPct;

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-52 rounded-lg bg-[#DDE3F0]/70 animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="paylite-card p-6 h-80 lg:col-span-6 animate-pulse bg-white/80" />
          <div className="paylite-card p-6 h-80 lg:col-span-6 animate-pulse bg-white/80" />
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="paylite-card p-8 text-center">
        <AlertTriangle className="mx-auto h-8 w-8 text-[#B91C1C]" />
        <h2 className="mt-3 text-base font-semibold text-[#0F172A]">Could not load bank simulator</h2>
        <p className="mt-1 text-sm text-[#475569]">{loadError}</p>
        <button
          type="button"
          onClick={() => void loadConfig()}
          className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[#DDE3F0] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
        >
          <RefreshCw className="h-4 w-4" />
          Reload
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <h1 className="text-[28px] font-bold tracking-tight text-[#0F172A] leading-tight">
          Bank simulator
        </h1>
        <span className="rounded-full border border-[#DDE3F0] bg-white px-2.5 py-0.5 text-xs font-medium text-[#475569]">
          Demo only
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Controls Card */}
        <section className="paylite-card p-6 lg:col-span-6 space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#0F172A]">Random outcome mix</h2>
            <span className={`text-xs font-semibold money-tabular ${total === 100 ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
              Total: {total}%
            </span>
          </div>

          <div className="space-y-5">
            <div>
              <div className="flex items-center justify-between text-xs mb-2">
                <label htmlFor="mix-approve" className="font-medium text-[#334155]">Approve</label>
                <span className="font-semibold text-[#0F172A] money-tabular">{config.approvePct}%</span>
              </div>
              <input
                id="mix-approve"
                type="range"
                min={0}
                max={100}
                value={config.approvePct}
                onChange={(e) => updateMix('approvePct', Number(e.target.value))}
                className="paylite-slider"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-2">
                <label htmlFor="mix-decline" className="font-medium text-[#334155]">Decline</label>
                <span className="font-semibold text-[#0F172A] money-tabular">{config.declinePct}%</span>
              </div>
              <input
                id="mix-decline"
                type="range"
                min={0}
                max={100}
                value={config.declinePct}
                onChange={(e) => updateMix('declinePct', Number(e.target.value))}
                className="paylite-slider"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-2">
                <label htmlFor="mix-timeout" className="font-medium text-[#334155]">Time out</label>
                <span className="font-semibold text-[#0F172A] money-tabular">{config.timeoutPct}%</span>
              </div>
              <input
                id="mix-timeout"
                type="range"
                min={0}
                max={100}
                value={config.timeoutPct}
                onChange={(e) => updateMix('timeoutPct', Number(e.target.value))}
                className="paylite-slider"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-4 border-t border-[#E5E8F2]">
            <div>
              <label htmlFor="sim-resp-delay" className="block text-xs font-medium text-[#334155] mb-1.5">
                Response delay (ms)
              </label>
              <input
                id="sim-resp-delay"
                type="number"
                min={0}
                max={5000}
                value={config.responseDelayMs}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setConfig((c) => ({ ...c, responseDelayMs: Number.isFinite(n) ? n : 0 }));
                }}
                className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3 py-2 text-sm text-[#0F172A] money-tabular"
              />
            </div>
            <div>
              <label htmlFor="sim-wh-delay" className="block text-xs font-medium text-[#334155] mb-1.5">
                Webhook delay (ms)
              </label>
              <input
                id="sim-wh-delay"
                type="number"
                min={100}
                max={10000}
                value={config.webhookDelayMs}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setConfig((c) => ({ ...c, webhookDelayMs: Number.isFinite(n) ? n : 100 }));
                }}
                className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3 py-2 text-sm text-[#0F172A] money-tabular"
              />
            </div>
            <div>
              <label htmlFor="sim-wh-repeat" className="block text-xs font-medium text-[#334155] mb-1.5">
                Webhook repeat count
              </label>
              <input
                id="sim-wh-repeat"
                type="number"
                min={1}
                max={10}
                value={config.webhookRepeatCount}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setConfig((c) => ({ ...c, webhookRepeatCount: Number.isFinite(n) ? n : 1 }));
                }}
                className="w-full rounded-lg border border-[#D4DBE9] bg-white px-3 py-2 text-sm text-[#0F172A] money-tabular"
              />
            </div>
          </div>

          <div className="space-y-3 pt-4 border-t border-[#E5E8F2]">
            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <span className="text-sm text-[#0F172A]">Send contradictory result</span>
              <input
                type="checkbox"
                checked={config.sendContradictoryResult}
                onChange={(e) => setConfig((c) => ({ ...c, sendContradictoryResult: e.target.checked }))}
                className="h-4 w-4 accent-[#3D52A0] cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <span className="text-sm text-[#0F172A]">Never send webhook</span>
              <input
                type="checkbox"
                checked={config.neverSendWebhook}
                onChange={(e) => setConfig((c) => ({ ...c, neverSendWebhook: e.target.checked }))}
                className="h-4 w-4 accent-[#3D52A0] cursor-pointer"
              />
            </label>
            <div className="flex items-center justify-between gap-4 pt-1">
              <span className="text-sm text-[#0F172A]">Retry timing profile</span>
              <div className="inline-flex rounded-lg border border-[#D4DBE9] bg-[#F4F2FA] p-0.5 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setConfig((c) => ({ ...c, timingProfile: 'demo' }))}
                  className={`rounded-md px-3 py-1 transition-colors cursor-pointer ${
                    config.timingProfile === 'demo' ? 'bg-white text-[#0F172A] shadow-xs font-semibold' : 'text-[#64748B]'
                  }`}
                >
                  Demo
                </button>
                <button
                  type="button"
                  onClick={() => setConfig((c) => ({ ...c, timingProfile: 'upi' }))}
                  className={`rounded-md px-3 py-1 transition-colors cursor-pointer ${
                    config.timingProfile === 'upi' ? 'bg-white text-[#0F172A] shadow-xs font-semibold' : 'text-[#64748B]'
                  }`}
                >
                  UPI-like
                </button>
              </div>
            </div>
          </div>

          {errorMsg && (
            <p className="rounded-lg bg-[#FEF2F2] border border-[#FECACA] px-3 py-2 text-xs font-medium text-[#B91C1C]" role="alert">
              {errorMsg}
            </p>
          )}
          {savedMsg && (
            <p className="rounded-lg bg-[#F0FDF4] border border-[#BBF7D0] px-3 py-2 text-xs font-medium text-[#15803D]">
              {savedMsg}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-[#E5E8F2]">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleReset()}
              className="rounded-lg border border-[#D4DBE9] bg-white px-4 py-2 text-sm font-semibold text-[#0F172A] hover:bg-[#F4F2FA] cursor-pointer"
            >
              Reset
            </button>
            <button
              type="button"
              disabled={saving || total !== 100}
              onClick={() => void handleApply()}
              className="paylite-btn-primary rounded-lg px-5 py-2 text-sm font-semibold cursor-pointer"
            >
              {saving ? 'Applying…' : 'Apply'}
            </button>
          </div>
        </section>

        {/* Test Payer IDs Reference Table */}
        <section className="paylite-card overflow-hidden lg:col-span-6">
          <div className="p-6 pb-4">
            <h2 className="text-base font-semibold text-[#0F172A]">Test payer IDs</h2>
            <p className="mt-1 text-xs text-[#64748B]">
              Deterministic failure triggers that override the random mix.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#EDE8F5]/75 border-y border-[#DDE3F0] text-xs font-medium text-[#475569]">
                  <th className="py-2.5 pl-6 pr-3">Payer ID</th>
                  <th className="py-2.5 px-3">Behaviour</th>
                  <th className="py-2.5 pl-3 pr-6">Expected result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAEDF5] text-xs">
                {TEST_PAYER_IDS.map((row) => (
                  <tr key={row.payerId}>
                    <td className="py-3 pl-6 pr-3 font-mono font-medium text-[#0F172A] whitespace-nowrap">
                      {row.payerId}
                    </td>
                    <td className="py-3 px-3 text-[#475569]">{row.behaviour}</td>
                    <td
                      className={`py-3 pl-3 pr-6 font-semibold whitespace-nowrap ${
                        row.tone === 'success'
                          ? 'text-[#15803D]'
                          : row.tone === 'error'
                            ? 'text-[#B91C1C]'
                            : 'text-[#7E22CE]'
                      }`}
                    >
                      {row.expectedResult}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
